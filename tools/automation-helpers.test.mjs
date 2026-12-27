import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildPendingBranchShiftTasks,
  buildBranchPerformanceKpis,
  buildChecklistShiftSummary,
  buildPendingEmployeeTasks,
  dedupeDailyReports,
  escapeHtml,
  isChecklistComplete,
  countInventoryRequestsForWorkDay,
  inventorySummaryLine,
  inventoryWorkDayWindow,
  isBranchOperational,
  NO_INVENTORY_OPERATIONS_MESSAGE,
  isScheduledTimeDue,
  isScheduledChecklistTask,
  missedReportIdempotencyKey,
  missedReportShifts,
  needsPreviousDateDataForSchedules,
  occurrenceDateForSchedule,
  operationalShiftAtRiyadhTime,
  profileMatchesReminderShift,
  riyadhClockDate,
  SCHEDULED_AUTOMATION_GRACE_MINUTES,
  scheduledDateForTime,
  scheduledReminderShift,
  shouldRunMissedReportSchedule,
  templateAppliesToBranch,
  timeMatches,
} from '../supabase-functions/run-scheduled-automations/automation-helpers.mjs';

const branchId = 'branch-1';
const date = '2026-11-16'; // Monday
const baseTask = (overrides = {}) => ({
  id: 'task-1',
  category: 'الصالة',
  task_title: 'فحص الطاولات',
  branch_id: branchId,
  shift_type: 'Morning',
  frequency: 'daily',
  is_active: true,
  ...overrides,
});

test('daily, archived, hourly and inventory-request templates are classified safely', () => {
  assert.equal(isScheduledChecklistTask(baseTask(), new Date('2026-11-16T09:00:00+03:00')), true);
  assert.equal(isScheduledChecklistTask(baseTask({ is_active: false })), false);
  assert.equal(isScheduledChecklistTask(baseTask({ active: false })), false);
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'hourly' })), false);
  assert.equal(isScheduledChecklistTask(baseTask({ task_type: 'inventory_request' })), false);
  assert.equal(isScheduledChecklistTask(baseTask({ task_type: 'inventory_count' })), false);
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'unknown' })), false);
});

test('weekly and monthly due dates use Riyadh calendar days, including month-end clamping', () => {
  const mondayEarlyRiyadh = new Date('2026-11-15T21:30:00.000Z');
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'weekly', day_of_week: 1 }), mondayEarlyRiyadh), true);
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'weekly', day_of_week: 0 }), mondayEarlyRiyadh), false);
  const november30Riyadh = new Date('2026-11-29T21:30:00.000Z');
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'monthly', day_of_month: 31 }), november30Riyadh), true);
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'monthly', day_of_month: 30 }), november30Riyadh), true);
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'monthly', day_of_month: 29 }), november30Riyadh), false);
});

test('weekly recurrence supports multiple selected days and falls back to legacy day_of_week', () => {
  const mondayRiyadh = new Date('2026-11-15T21:30:00.000Z');
  const wednesdayRiyadh = new Date('2026-11-17T21:30:00.000Z');
  const tuesdayRiyadh = new Date('2026-11-16T21:30:00.000Z');
  const multiDay = baseTask({ frequency: 'weekly', days_of_week: [1, 3], day_of_week: 6 });

  assert.equal(isScheduledChecklistTask(multiDay, mondayRiyadh), true);
  assert.equal(isScheduledChecklistTask(multiDay, wednesdayRiyadh), true);
  assert.equal(isScheduledChecklistTask(multiDay, tuesdayRiyadh), false);
  assert.equal(isScheduledChecklistTask(baseTask({ frequency: 'weekly', days_of_week: [], day_of_week: 1 }), mondayRiyadh), true);
});

test('scheduled time matching handles post-midnight grace without running next-day schedules early', () => {
  const atLocalTime = (hour, minute) => {
    const current = new Date(0);
    current.setUTCHours(hour, minute, 0, 0);
    return current;
  };

  assert.equal(timeMatches('23:58:00', atLocalTime(0, 3)), true);
  assert.equal(timeMatches('00:05', atLocalTime(0, 0)), true);
  assert.equal(timeMatches('00:05', atLocalTime(23, 59)), false);
  assert.equal(timeMatches('23:45', atLocalTime(0, 1)), false);
  assert.equal(timeMatches('25:00', atLocalTime(1, 0)), false);
  assert.equal(scheduledDateForTime('23:58', atLocalTime(0, 3), '2026-11-25'), '2026-11-24');
  assert.equal(scheduledDateForTime('00:05', atLocalTime(0, 3), '2026-11-25'), '2026-11-25');

  const firstRunOccurrence = scheduledDateForTime('23:58', atLocalTime(23, 58), '2026-11-24');
  const retryOccurrence = scheduledDateForTime('23:58', atLocalTime(0, 3), '2026-11-25');
  assert.equal(firstRunOccurrence, '2026-11-24');
  assert.equal(retryOccurrence, firstRunOccurrence, 'the 00:03 retry must reuse the prior date as its dedupe key');
});

test('blank reminder schedules use the current operational Riyadh shift and honor explicit shifts', () => {
  const at = iso => riyadhClockDate(new Date(iso));
  const at1329 = at('2026-12-17T10:29:00.000Z');
  const at1724 = at('2026-12-17T14:24:00.000Z');

  assert.equal(at1329.toISOString(), '2026-12-17T13:29:00.000Z');
  assert.equal(operationalShiftAtRiyadhTime(at1329), 'Morning');
  assert.equal(scheduledReminderShift(null, at1329), 'Morning');
  assert.equal(operationalShiftAtRiyadhTime(at1724), 'Evening');
  assert.equal(scheduledReminderShift('', at1724), 'Evening');
  assert.equal(scheduledReminderShift('Morning', at1724), 'Morning', 'a configured shift remains explicit');
  assert.equal(operationalShiftAtRiyadhTime(at('2026-12-17T02:29:00.000Z')), null, '05:29 is before opening');
  assert.equal(operationalShiftAtRiyadhTime(at('2026-12-17T02:30:00.000Z')), 'Morning', '05:30 opens the morning shift');
  assert.equal(operationalShiftAtRiyadhTime(at('2026-12-17T12:29:00.000Z')), 'Morning', '15:29 is still morning');
  assert.equal(operationalShiftAtRiyadhTime(at('2026-12-17T12:30:00.000Z')), 'Evening', '15:30 starts evening');
  assert.equal(operationalShiftAtRiyadhTime(at('2026-12-17T23:29:00.000Z')), 'Evening', '02:29 remains in evening');
  assert.equal(operationalShiftAtRiyadhTime(at('2026-12-17T23:30:00.000Z')), null, '02:30 closes the branch day');
  assert.equal(operationalShiftAtRiyadhTime(at('2026-12-17T01:00:00.000Z')), null, '04:00 is outside branch hours');
  assert.equal(profileMatchesReminderShift('Morning', null, 'Evening'), false);
  assert.equal(profileMatchesReminderShift('Evening', null, 'Evening'), true);
  assert.equal(profileMatchesReminderShift('Both', null, 'Evening'), true);
  assert.equal(profileMatchesReminderShift(null, null, 'Evening'), true, 'legacy unassigned profiles follow the active shift');
  assert.equal(profileMatchesReminderShift(null, 'Evening', 'Evening'), false, 'explicit schedules preserve assigned-shift filtering');
});

test('report alerts and supervisor reminders wait until due and use the Riyadh clock', () => {
  const at = iso => riyadhClockDate(new Date(iso));
  const at1710 = at('2026-12-20T14:10:00.000Z');
  const at1720 = at('2026-12-20T14:20:00.000Z');
  const at1724 = at('2026-12-20T14:24:00.000Z');
  const at1730 = at('2026-12-20T14:30:00.000Z');
  const at1735 = at('2026-12-20T14:35:00.000Z');

  assert.equal(SCHEDULED_AUTOMATION_GRACE_MINUTES, 10);
  assert.equal(at1710.toISOString(), '2026-12-20T17:10:00.000Z');
  assert.equal(isScheduledTimeDue('17:15', at1710), false);
  assert.equal(isScheduledTimeDue('17:15', at1720), true);
  assert.equal(isScheduledTimeDue('17:18', at1720), true);
  assert.equal(isScheduledTimeDue('17:24', at1720), false);
  assert.equal(isScheduledTimeDue('17:24', at1724), true);
  assert.equal(isScheduledTimeDue('17:24', at1730), true);
  assert.equal(isScheduledTimeDue('17:24', at1735), false);
  assert.equal(isScheduledTimeDue('23:52', at('2026-12-20T21:02:00.000Z')), true);
  assert.equal(scheduledDateForTime('23:52', at('2026-12-20T21:02:00.000Z'), '2026-12-21', 10), '2026-12-20');
});

test('duplicate missed-report rows send once per matching scope and share a provider idempotency key', () => {
  const schedules = [
    { id: 'early', report_type: 'missed_report_alert', branch_id: null, shift_type: null, send_time: '17:15:00', is_active: true, last_run_date: '2026-12-19' },
    { id: 'later', report_type: 'missed_report_alert', branch_id: null, shift_type: null, send_time: '17:18:00', is_active: true, last_run_date: '2026-12-19' },
  ];
  const at = iso => riyadhClockDate(new Date(iso));
  const at1710 = at('2026-12-20T14:10:00.000Z');
  const at1715 = at('2026-12-20T14:15:00.000Z');
  const at1718 = at('2026-12-20T14:18:00.000Z');
  const at1720 = at('2026-12-20T14:20:00.000Z');
  const at1724 = at('2026-12-20T14:24:00.000Z');

  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[0], at1710, '2026-12-20', '2026-12-20'), false);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[1], at1710, '2026-12-20', '2026-12-20'), false);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[0], at1715, '2026-12-20', '2026-12-20'), true);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[1], at1715, '2026-12-20', '2026-12-20'), false);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[0], at1718, '2026-12-20', '2026-12-20'), false);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[1], at1718, '2026-12-20', '2026-12-20'), true);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[0], at1720, '2026-12-20', '2026-12-20'), false);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[1], at1720, '2026-12-20', '2026-12-20'), true);
  assert.equal(shouldRunMissedReportSchedule(schedules, schedules[1], at1724, '2026-12-20', '2026-12-20'), true);

  const afterSuccess = [{ ...schedules[0], last_run_date: '2026-12-20' }, schedules[1]];
  assert.equal(shouldRunMissedReportSchedule(afterSuccess, afterSuccess[1], at1720, '2026-12-20', '2026-12-20'), false);
  assert.equal(missedReportIdempotencyKey(schedules[0], '2026-12-20'), 'missed-report-alert/2026-12-20/all/all');
  assert.equal(missedReportIdempotencyKey(schedules[0], '2026-12-20'), missedReportIdempotencyKey(schedules[1], '2026-12-20'));
});

test('summary splits Both tasks by shift and counts only matching completed logs', () => {
  const tasks = [
    baseTask({ id: 'morning', frequency: 'daily' }),
    baseTask({ id: 'both', category: 'البار', shift_type: 'Both' }),
    baseTask({ id: 'hourly', category: 'الصالة', frequency: 'hourly' }),
    baseTask({ id: 'archived', category: 'الصالة', is_active: false }),
  ];
  const logs = [
    { template_id: 'morning', branch_id: branchId, execution_date: date, shift_type: 'Morning', status: 'Completed' },
    { template_id: 'both', branch_id: branchId, execution_date: date, shift_type: 'Morning', status: 'مكتمل' },
    { template_id: 'both', branch_id: branchId, execution_date: date, shift_type: 'Evening', status: 'flagged' },
    { template_id: 'morning', branch_id: branchId, execution_date: date, shift_type: 'Evening', status: 'Completed' },
  ];
  assert.deepEqual(buildChecklistShiftSummary(tasks, logs, { branchId, shiftType: 'Morning', date }), [
    { category: 'البار', total: 1, done: 1 },
    { category: 'الصالة', total: 1, done: 1 },
  ]);
  assert.deepEqual(buildChecklistShiftSummary(tasks, logs, { branchId, shiftType: 'Evening', date }), [
    { category: 'البار', total: 1, done: 0 },
  ]);
});

test('branch performance separates delivered zero sales from a missing shift report and uses scoped checklist counts', () => {
  const tasks = [
    baseTask({ id: 'morning-task', shift_type: 'Morning' }),
    baseTask({ id: 'evening-task', shift_type: 'Evening' }),
    baseTask({ id: 'other-branch-task', branch_id: 'branch-2' }),
    baseTask({ id: 'hourly-task', frequency: 'hourly' }),
  ];
  const logs = [
    { template_id: 'morning-task', branch_id: branchId, execution_date: date, shift_type: 'Morning', status: 'completed' },
    { template_id: 'evening-task', branch_id: branchId, execution_date: date, shift_type: 'Evening', status: 'flagged' },
    { template_id: 'other-branch-task', branch_id: 'branch-2', execution_date: date, shift_type: 'Morning', status: 'completed' },
    { template_id: 'morning-task', branch_id: branchId, execution_date: '2026-11-15', shift_type: 'Morning', status: 'completed' },
  ];
  const reports = [
    { id: 'zero-sales', branch_id: branchId, report_date: date, shift_type: 'Morning', total_sales: 0 },
    { id: 'other-branch', branch_id: 'branch-2', report_date: date, shift_type: 'Morning', total_sales: 950 },
    { id: 'wrong-date', branch_id: branchId, report_date: '2026-11-15', shift_type: 'Evening', total_sales: 800 },
  ];

  const stats = buildBranchPerformanceKpis(tasks, logs, reports, { branchId, shiftTypes: ['Morning', 'Evening'], date });
  assert.deepEqual(stats.reportShifts, [
    { shiftType: 'Morning', submitted: true, reportCount: 1, duplicateReportCount: 0, sales: 0, salesReportCount: 1 },
    { shiftType: 'Evening', submitted: false, reportCount: 0, duplicateReportCount: 0, sales: null, salesReportCount: 0 },
  ]);
  assert.equal(stats.deliveredShifts, 1);
  assert.equal(stats.expectedShifts, 2);
  assert.equal(stats.sales, 0, 'a recorded zero must remain a real sales value');
  assert.equal(stats.checklist.total, 2);
  assert.equal(stats.checklist.done, 1);
  assert.equal(stats.checklist.pending, 1);
  assert.deepEqual(stats.checklistByShift, [
    { shiftType: 'Morning', total: 1, done: 1 },
    { shiftType: 'Evening', total: 1, done: 0 },
  ]);

  const statsFromRiyadhDate = buildBranchPerformanceKpis([], [], [reports[0]], {
    branchId, shiftTypes: ['Morning'], date: new Date('2026-11-15T21:30:00.000Z'),
  });
  assert.equal(statsFromRiyadhDate.reportShifts[0].submitted, true);
  assert.equal(statsFromRiyadhDate.sales, 0);
});

test('a delivered report without numeric sales remains delivered while sales stay unavailable', () => {
  const stats = buildBranchPerformanceKpis([], [], [
    { branch_id: branchId, report_date: date, shift_type: 'Morning', total_sales: null },
    { branch_id: branchId, report_date: date, shift_type: 'Morning', total_sales: '' },
  ], { branchId, shiftTypes: ['Morning'], date });
  assert.equal(stats.reportShifts[0].submitted, true);
  assert.equal(stats.reportShifts[0].reportCount, 1);
  assert.equal(stats.reportShifts[0].duplicateReportCount, 1);
  assert.equal(stats.deliveredReportCount, 1);
  assert.equal(stats.duplicateReportCount, 1);
  assert.equal(stats.reportShifts[0].sales, null);
  assert.equal(stats.sales, null);
  assert.equal(stats.salesReportCount, 0);
});

test('a morning report remains at zero checklist completions when only evening logs exist', () => {
  const tasks = [
    baseTask({ id: 'morning-task', shift_type: 'Morning' }),
    baseTask({ id: 'evening-task', shift_type: 'Evening' }),
  ];
  const logs = [
    { template_id: 'evening-task', branch_id: branchId, execution_date: date, shift_type: 'Evening', executed_by: 'waiter-1', status: 'Completed' },
  ];
  const reports = [
    { branch_id: branchId, report_date: date, shift_type: 'Morning', total_sales: 0 },
  ];

  const stats = buildBranchPerformanceKpis(tasks, logs, reports, { branchId, shiftTypes: ['Morning', 'Evening'], date });
  assert.equal(stats.reportShifts[0].submitted, true);
  assert.deepEqual(stats.checklistByShift, [
    { shiftType: 'Morning', total: 1, done: 0 },
    { shiftType: 'Evening', total: 1, done: 1 },
  ]);
  assert.equal(stats.checklist.done, 1, 'the aggregate can count the evening log without attributing it to morning');
});

test('duplicate reports use the newest created_at, break ties by lowest ID, and do not inflate sales or report totals', () => {
  const reports = [
    { id: 'z-later-id', branch_id: branchId, report_date: date, shift_type: 'Morning', total_sales: 700, created_at: '2026-11-16T10:00:00Z' },
    { id: 'a-older', branch_id: branchId, report_date: date, shift_type: 'Morning', total_sales: 300, created_at: '2026-11-16T09:00:00Z' },
    { id: 'a-tie-winner', branch_id: branchId, report_date: date, shift_type: 'Morning', total_sales: 500, created_at: '2026-11-16T10:00:00Z' },
    { id: 'other-shift', branch_id: branchId, report_date: date, shift_type: 'Evening', total_sales: 90, created_at: '2026-11-16T10:00:00Z' },
  ];

  const canonical = dedupeDailyReports(reports);
  assert.equal(canonical.length, 2);
  assert.equal(canonical.find(row => row.report.shift_type === 'Morning').report.id, 'a-tie-winner');
  assert.equal(canonical.find(row => row.report.shift_type === 'Morning').duplicateCount, 2);

  const stats = buildBranchPerformanceKpis([], [], reports, { branchId, shiftTypes: ['Morning', 'Evening'], date });
  assert.equal(stats.sales, 590);
  assert.equal(stats.deliveredReportCount, 2);
  assert.equal(stats.salesReportCount, 2);
  assert.equal(stats.duplicateReportCount, 2);
});

test('pending tasks use shared branch completion and require branch, shift and category match', () => {
  const tasks = [
    baseTask({ id: 'done' }),
    baseTask({ id: 'pending' }),
    baseTask({ id: 'evening', shift_type: 'Evening' }),
    baseTask({ id: 'hourly', frequency: 'hourly' }),
    baseTask({ id: 'other-branch', branch_id: 'branch-2' }),
    baseTask({ id: 'other-category', category: 'البار' }),
  ];
  const employee = { id: 'waiter-1', role: 'Waiter', shift_type: 'Morning' };
  const logs = [
    { template_id: 'done', branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: employee.id, status: 'done' },
    { template_id: 'pending', branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: employee.id, status: 'flagged' },
    { template_id: 'pending', branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: 'someone-else', status: 'completed' },
  ];
  const pending = buildPendingEmployeeTasks(tasks, logs, employee, { branchId, date });
  assert.deepEqual(pending, [], 'a teammate completing a shared task closes it for every assignee');
  const open = buildPendingEmployeeTasks([baseTask({ id: 'open' })], logs, employee, { branchId, date });
  assert.deepEqual(open.map(row => row.task.id), ['open']);
  assert.equal(open[0].shiftType, 'Morning');
  assert.deepEqual(buildPendingEmployeeTasks([tasks.find(task => task.id === 'other-branch')], logs, employee, { branchId, date }), []);
});

test('supervisor pending tasks use shared completion only for the exact branch, date, shift and category', () => {
  const tasks = [
    baseTask({ id: 'done-by-teammate' }),
    baseTask({ id: 'still-pending' }),
    baseTask({ id: 'both-shifts', shift_type: 'Both' }),
    baseTask({ id: 'evening-only', shift_type: 'Evening' }),
    baseTask({ id: 'other-branch', branch_id: 'branch-2' }),
    baseTask({ id: 'other-category', category: 'البار' }),
  ];
  const logs = [
    { template_id: 'done-by-teammate', branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: 'waiter-9', status: 'Completed' },
    { template_id: 'still-pending', branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: 'waiter-9', status: 'flagged' },
    { template_id: 'still-pending', branch_id: branchId, execution_date: '2026-11-15', shift_type: 'Morning', executed_by: 'waiter-9', status: 'Completed' },
    { template_id: 'both-shifts', branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: 'waiter-9', status: 'Completed' },
    { template_id: 'both-shifts', branch_id: branchId, execution_date: date, shift_type: 'Evening', executed_by: 'waiter-9', status: 'flagged' },
    { template_id: 'evening-only', branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: 'waiter-9', status: 'Completed' },
    { template_id: 'other-branch', branch_id: 'branch-2', execution_date: date, shift_type: 'Morning', executed_by: 'waiter-9', status: 'Completed' },
  ];

  const morning = buildPendingBranchShiftTasks(tasks, logs, { branchId, shiftType: 'Morning', date, categories: ['الصالة'] });
  const evening = buildPendingBranchShiftTasks(tasks, logs, { branchId, shiftType: 'Evening', date, categories: ['الصالة'] });
  assert.deepEqual(morning.map(row => row.task.id), ['still-pending']);
  assert.deepEqual(evening.map(row => row.task.id), ['both-shifts', 'evening-only']);
});

test('Both-shift employees see separate occurrences; a morning completion does not close evening', () => {
  const task = baseTask({ shift_type: 'Both' });
  const employee = { id: 'waiter-2', role: 'Waiter', shift_type: 'Both' };
  const logs = [{ template_id: task.id, branch_id: branchId, execution_date: date, shift_type: 'Morning', executed_by: employee.id, status: 'completed' }];
  assert.deepEqual(buildPendingEmployeeTasks([task], logs, employee, { branchId, date }).map(row => row.shiftType), ['Evening']);
});

test('legacy no-shift logs do not close a Both-shift task twice', () => {
  const task = baseTask({ shift_type: 'Both' });
  const employee = { id: 'waiter-3', role: 'Waiter', shift_type: 'Both' };
  const legacyLog = { template_id: task.id, branch_id: branchId, execution_date: date, shift_type: null, executed_by: employee.id, status: 'completed' };
  assert.deepEqual(buildPendingEmployeeTasks([task], [legacyLog], employee, { branchId, date }).map(row => row.shiftType), ['Morning', 'Evening']);
});

test('status matching is case-insensitive and HTML output escapes untrusted text', () => {
  assert.equal(isChecklistComplete('Completed'), true);
  assert.equal(isChecklistComplete('flagged'), false);
  assert.equal(escapeHtml(`<a title="x">O'Reilly & Co</a>`), '&lt;a title=&quot;x&quot;&gt;O&#39;Reilly &amp; Co&lt;/a&gt;');
});

test('scheduled email escapes supervisor names and builds task reminders through escaped alert cards', () => {
  const source = readFileSync(new URL('../supabase-functions/run-scheduled-automations/index.ts', import.meta.url), 'utf8');
  assert.match(source, /escapeHtml\(sup\.full_name \|\| ''\)/);
  assert.match(source, /function alertBanner\(title: string, detail: string\)[\s\S]*?escapeHtml\(detail\)/);
  assert.match(source, /function alertTaskCard\(title: string, metadata: string, note = ''\)[\s\S]*?escapeHtml\(title\)[\s\S]*?escapeHtml\(metadata\)/);
  assert.match(source, /alertBanner\('حان موعد تنفيذ المهمة', `موعد التنفيذ \$\{String\(t\.target_time\)\.slice\(0, 5\)\}/);
});

test('manager report summary renders active-branch KPI cards and only includes sales for submitted reports', () => {
  const source = readFileSync(new URL('../supabase-functions/run-scheduled-automations/index.ts', import.meta.url), 'utf8');
  assert.match(source, /buildBranchPerformanceKpis\(allTemplates, logsForScheduledWork, reportsOnScheduleDate/);
  assert.match(source, /const scopeBranches = sch\.branch_id \? operationalBranches\.filter/);
  assert.match(source, /branchPerformance\.map\(\(row: any\) => branchPerformanceCard/);
  assert.match(source, /const shiftTypes = \['Morning', 'Evening'\]/);
  assert.match(source, /Morning: 'ملخص الوردية الصباحية'/);
  assert.match(source, /Evening: 'ملخص الوردية المسائية'/);
  assert.match(source, /sectionTitle\('ملخص إنجاز الفرع بالكامل'\)/);
  assert.match(source, /const salesValue = submitted && report\.salesReportCount \? formatRiyal\(report\.sales\) : 'غير متوفر'/);
  assert.match(source, /const shifts = \['Morning', 'Evening'\]/);
  assert.match(source, /salesReportCount \? formatRiyal\(totalSales\) : 'غير متوفر'/);
  assert.match(source, /emailKpiCell\('تقارير الورديات المسلّمة'/);
  assert.match(source, /emailKpiCell\('التشيك ليست المنفذة'/);
  assert.match(source, /function escapeEmailTextWithIsolatedRatios[\s\S]*?<bdi dir="ltr" style="unicode-bidi:isolate;white-space:nowrap;">/);
  assert.match(source, /font-size:15px;white-space:nowrap/);
  assert.match(source, /dedupeDailyReports\(rawScopeReports\)/);
  assert.match(source, /استُبعد \$\{duplicateReportCount\} تقرير مكرر/);
  assert.match(source, /team_status,created_at/);
  assert.doesNotMatch(source, /scopeReports\.reduce\(\(s: number, r: any\) => s \+ \(Number\(r\.total_sales\) \|\| 0\)/);
});

test('planned branches stay out of automation until lifecycle status is explicitly operational', () => {
  const planned = { lifecycle_status: 'planned', planned_opening_date: null };
  assert.equal(isBranchOperational(planned, date), false);
  planned.planned_opening_date = '2026-11-18';
  assert.equal(isBranchOperational(planned, '2026-11-17'), false);
  assert.equal(isBranchOperational(planned, '2026-11-18'), false);
  assert.equal(isBranchOperational({ lifecycle_status: 'planned', planned_opening_date: '2020-01-01' }, date), false);
  assert.equal(isBranchOperational({ lifecycle_status: null }, date), true);
  assert.equal(isBranchOperational({ lifecycle_status: 'operational' }, date), true);
});

test('scheduled worker applies lifecycle gating to task reminders, reports and branch-scoped schedules', () => {
  const source = readFileSync(new URL('../supabase-functions/run-scheduled-automations/index.ts', import.meta.url), 'utf8');
  assert.match(source, /import\s+\{[^}]*isBranchOperational[^}]*\}/s);
  assert.match(source, /const isBranchActive = \(branchId: string \| null\) => isBranchOperational\(branchById\.get\(branchId\), today\)/);
  assert.match(source, /const operationalBranches = branches\.filter\(\(branch: any\) => isBranchOperational\(branch, today\)\)/);
  assert.match(source, /operationalBranchIds\.has\(report\.branch_id\)/);
  assert.match(source, /if \(sch\.branch_id && !isBranchActive\(sch\.branch_id\)\) continue/);
  assert.match(source, /isBranchActive\(p\.branch_id\)/);
});

test('multi-branch template links override legacy branch_id; unlinked templates remain global', () => {
  const linked = baseTask({
    branch_id: 'branch-1',
    checklist_template_branches: [{ branch_id: 'branch-1' }, { branch_id: 'branch-2' }],
  });
  const global = baseTask({ id: 'global', branch_id: null, checklist_template_branches: [] });
  assert.equal(templateAppliesToBranch(linked, 'branch-1'), true);
  assert.equal(templateAppliesToBranch(linked, 'branch-2'), true);
  assert.equal(templateAppliesToBranch(linked, 'branch-3'), false);
  assert.equal(templateAppliesToBranch(global, 'branch-2'), true);
  assert.equal(buildPendingEmployeeTasks([linked], [], { id: 'waiter-2', role: 'Waiter', shift_type: 'Morning' }, { branchId: 'branch-2', date })[0].task.id, linked.id);
});

test('evening schedules after midnight belong to the shift start date', () => {
  const now = riyadhClockDate(new Date('2026-12-22T23:50:00.000Z')); // 02:50 Riyadh next day
  const today = '2026-12-23';
  assert.equal(occurrenceDateForSchedule({ report_type: 'checklist_summary', shift_type: 'Evening', send_time: '02:45:00' }, now, today), '2026-12-22');
  assert.equal(occurrenceDateForSchedule({ report_type: 'checklist_summary', shift_type: 'Morning', send_time: '15:45:00' }, now, today), today);
  assert.equal(occurrenceDateForSchedule({ report_type: 'employee_task_reminder', shift_type: 'Evening', send_time: '23:30:00' }, now, today), today);
  // Both-shift manager summary after midnight closes the previous day.
  assert.equal(occurrenceDateForSchedule({ report_type: 'manager_reports_summary', shift_type: null, send_time: '03:15:00' }, now, today), '2026-12-22');
  assert.equal(occurrenceDateForSchedule({ report_type: 'manager_reports_summary', shift_type: null, send_time: '15:45:00' }, now, today), '2026-12-22');
  // 07:00 management report covers all of yesterday.
  const morning = riyadhClockDate(new Date('2026-12-23T04:00:00.000Z')); // 07:00 Riyadh
  assert.equal(occurrenceDateForSchedule({ report_type: 'manager_reports_summary', shift_type: null, send_time: '07:00:00' }, morning, '2026-12-23'), '2026-12-22');
});

test('previous-day data is fetched for 03:00 and 07:00 closing summaries', () => {
  const noEarly = new Set(['missed_report_alert', 'supervisor_task_reminder']);
  const at0700 = riyadhClockDate(new Date('2026-12-24T04:00:00.000Z')); // 07:00 Riyadh
  assert.equal(needsPreviousDateDataForSchedules(
    [{ report_type: 'manager_reports_summary', shift_type: null, send_time: '07:00:00' }],
    at0700, '2026-12-24', noEarly), true);
  const at0300 = riyadhClockDate(new Date('2026-12-24T00:00:00.000Z')); // 03:00 Riyadh
  assert.equal(needsPreviousDateDataForSchedules(
    [{ report_type: 'checklist_summary', shift_type: 'Evening', send_time: '03:00:00' }],
    at0300, '2026-12-24', noEarly), true);
  const at1600 = riyadhClockDate(new Date('2026-12-24T13:00:00.000Z')); // 16:00 Riyadh
  assert.equal(needsPreviousDateDataForSchedules(
    [{ report_type: 'checklist_summary', shift_type: 'Morning', send_time: '16:00:00' }],
    at1600, '2026-12-24', noEarly), false);
});

test('missed report alert targets the ended shift and honors explicit shift scope', () => {
  const evening = riyadhClockDate(new Date('2026-12-22T14:20:00.000Z')); // 17:20 Riyadh
  const morning = riyadhClockDate(new Date('2026-12-22T05:00:00.000Z')); // 08:00 Riyadh
  assert.deepEqual(missedReportShifts({ shift_type: null }, evening), ['Morning']);
  assert.deepEqual(missedReportShifts({ shift_type: null }, morning), ['Evening']);
  assert.deepEqual(missedReportShifts({ shift_type: 'Evening' }, evening), ['Evening']);
});

test('inventory summary shows the exact agreed phrase when no inventory is recorded for the work day', () => {
  assert.equal(NO_INVENTORY_OPERATIONS_MESSAGE, 'لا توجد عمليات جرد مسجلة في هذة الوردية');
  assert.equal(inventorySummaryLine([], { branchId, date: '2026-12-26' }), 'لا توجد عمليات جرد مسجلة في هذة الوردية');
  // Another branch's inventory does not cover this branch.
  const otherBranch = [{ branch_id: 'branch-2', shift_type: 'Evening', created_at: '2026-12-26T20:00:00+03:00' }];
  assert.equal(inventorySummaryLine(otherBranch, { branchId, date: '2026-12-26' }), 'لا توجد عمليات جرد مسجلة في هذة الوردية');
});

test('inventory summary shows a count and no phrase when inventory is recorded for the work day', () => {
  const requests = [
    { branch_id: branchId, shift_type: 'Morning', created_at: '2026-12-26T15:00:00+03:00' },
    { branch_id: branchId, shift_type: 'Evening', created_at: '2026-12-27T01:30:00+03:00' },
  ];
  const line = inventorySummaryLine(requests, { branchId, date: '2026-12-26' });
  assert.equal(line, 'عمليات جرد مسجلة: 2');
  assert.ok(!line.includes(NO_INVENTORY_OPERATIONS_MESSAGE));
});

test('previous-day inventory window excludes today daytime records and keeps post-midnight evening inventory', () => {
  // 07:00 / 03:00 summaries close 2026-12-26; a request saved during
  // 2026-12-27 daytime must not retroactively cover the previous work day,
  // while the evening inventory saved at 01:30 after midnight belongs to it.
  const requests = [
    { branch_id: branchId, shift_type: 'Evening', created_at: '2026-12-27T01:30:00+03:00' },
    { branch_id: branchId, shift_type: 'Morning', created_at: '2026-12-27T10:00:00+03:00' },
    { branch_id: branchId, shift_type: 'Morning', created_at: '2026-12-26T04:00:00+03:00' },
  ];
  assert.equal(countInventoryRequestsForWorkDay(requests, { branchId, date: '2026-12-26' }), 1);
  assert.equal(countInventoryRequestsForWorkDay(requests, { branchId, date: '2026-12-27' }), 1);
  assert.deepEqual(inventoryWorkDayWindow('2026-12-26'), {
    start: '2026-12-26T02:30:00.000Z', // 05:30 Riyadh opening
    end: '2026-12-26T23:30:00.000Z', // 02:30 Riyadh closing after midnight
  });
  assert.equal(inventoryWorkDayWindow('not-a-date'), null);
});

test('scheduled summaries render a per-branch inventory line in email and PDF from inventory_requests', () => {
  const source = readFileSync(new URL('../supabase-functions/run-scheduled-automations/index.ts', import.meta.url), 'utf8');
  assert.match(source, /sbGetFiltered\(\s*'inventory_requests'/);
  assert.match(source, /inventorySummaryLine\(requests, \{ branchId: branch\.id, date: scheduleDate \}\)/);
  assert.equal((source.match(/sectionTitle\('عمليات الجرد'\)/g) || []).length, 2, 'checklist and manager summaries both carry the line');
  assert.equal((source.match(/title: 'عمليات الجرد'/g) || []).length, 2, 'both summary PDFs carry the line');
  // Commitment chart stays last in the checklist summary.
  assert.ok(source.indexOf("sectionTitle('عمليات الجرد')") < source.indexOf("sectionTitle('أعلى الفروع التزاماً')"));
});
