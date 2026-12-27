const ROLE_CATEGORY = { Barista: 'البار', Waiter: 'الصالة', Kitchen: 'المطبخ' };
const SHIFTS = ['Morning', 'Evening'];

function riyadhDateParts(value) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short'
  }).formatToParts(date);
  const out = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    year: Number(out.year), month: Number(out.month), day: Number(out.day),
    weekday: ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[out.weekday]
  };
}

export function riyadhClockDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23'
  }).formatToParts(value);
  const out = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return new Date(Date.UTC(
    Number(out.year), Number(out.month) - 1, Number(out.day),
    Number(out.hour), Number(out.minute), Number(out.second), value.getUTCMilliseconds()
  ));
}

export const SCHEDULED_AUTOMATION_GRACE_MINUTES = 10;

export function isPostMidnightTimeMatch(sendTime, current, graceMinutes = 7) {
  const [hour, minute] = String(sendTime ?? '').split(':').slice(0, 2).map(Number);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute > 59) return false;

  const targetMinutes = hour * 60 + minute;
  const currentMinutes = current.getUTCHours() * 60 + current.getUTCMinutes();
  const difference = currentMinutes - targetMinutes;
  const elapsedAfterMidnight = difference + 1440;
  const allowedGrace = Number.isInteger(graceMinutes) && graceMinutes >= 0 ? graceMinutes : 7;
  return difference < 0 && targetMinutes >= 1440 - allowedGrace && currentMinutes <= allowedGrace
    && elapsedAfterMidnight >= 0 && elapsedAfterMidnight <= allowedGrace;
}

export function timeMatches(sendTime, current) {
  const [hour, minute] = String(sendTime ?? '').split(':').slice(0, 2).map(Number);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute > 59) return false;
  const difference = (current.getUTCHours() * 60 + current.getUTCMinutes()) - (hour * 60 + minute);
  // Keep the existing ±7-minute window and allow its post-midnight portion
  // for late-night schedules, but never run a new-day schedule early.
  return Math.abs(difference) <= 7 || isPostMidnightTimeMatch(sendTime, current);
}

export function isScheduledTimeDue(sendTime, current, lateGraceMinutes = SCHEDULED_AUTOMATION_GRACE_MINUTES) {
  const [hour, minute] = String(sendTime ?? '').split(':').slice(0, 2).map(Number);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute > 59) return false;
  const allowedGrace = Number.isInteger(lateGraceMinutes) && lateGraceMinutes >= 0 ? lateGraceMinutes : 0;
  const targetMinutes = hour * 60 + minute;
  const currentMinutes = current.getUTCHours() * 60 + current.getUTCMinutes();
  const difference = currentMinutes - targetMinutes;
  return (difference >= 0 && difference <= allowedGrace)
    || isPostMidnightTimeMatch(sendTime, current, allowedGrace);
}

export function scheduledDateForTime(sendTime, current, currentDate, postMidnightGraceMinutes = 7) {
  if (!isPostMidnightTimeMatch(sendTime, current, postMidnightGraceMinutes)) return currentDate;
  const date = new Date(`${currentDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function missedReportIdempotencyKey(schedule, occurrenceDate) {
  if (schedule?.report_type !== 'missed_report_alert') return null;
  const branchScope = schedule.branch_id == null ? 'all' : String(schedule.branch_id);
  const shiftScope = schedule.shift_type === 'Morning' || schedule.shift_type === 'Evening'
    ? schedule.shift_type
    : 'all';
  return `missed-report-alert/${String(occurrenceDate || '').slice(0, 10)}/${branchScope}/${shiftScope}`;
}

export function shouldRunMissedReportSchedule(schedules, currentSchedule, current, currentDate, occurrenceDate) {
  if (currentSchedule?.report_type !== 'missed_report_alert') return true;
  const sameScope = (schedules || []).filter(schedule =>
    schedule?.is_active !== false &&
    schedule?.report_type === 'missed_report_alert' &&
    String(schedule?.branch_id ?? '') === String(currentSchedule?.branch_id ?? '') &&
    String(schedule?.shift_type ?? '') === String(currentSchedule?.shift_type ?? '')
  );
  const occurrence = String(occurrenceDate || '').slice(0, 10);
  if (sameScope.some(schedule => String(schedule?.last_run_date || '').slice(0, 10) === occurrence)) return false;

  const dueSchedules = sameScope.filter(schedule =>
    isScheduledTimeDue(schedule?.send_time, current) &&
    scheduledDateForTime(schedule.send_time, current, currentDate, SCHEDULED_AUTOMATION_GRACE_MINUTES) === occurrence
  ).sort((left, right) =>
    String(right?.send_time || '').localeCompare(String(left?.send_time || '')) ||
    String(left?.id || '').localeCompare(String(right?.id || ''))
  );
  return dueSchedules.length > 0 && String(dueSchedules[0]?.id ?? '') === String(currentSchedule?.id ?? '');
}

export function operationalShiftAtRiyadhTime(current) {
  if (!(current instanceof Date) || !Number.isFinite(current.getTime())) return null;
  const currentMinutes = current.getUTCHours() * 60 + current.getUTCMinutes();
  if (currentMinutes >= 330 && currentMinutes < 930) return 'Morning';
  if (currentMinutes >= 930 || currentMinutes < 150) return 'Evening';
  return null;
}

export function scheduledReminderShift(configuredShift, current) {
  return configuredShift === 'Morning' || configuredShift === 'Evening'
    ? configuredShift
    : operationalShiftAtRiyadhTime(current);
}

export function profileMatchesReminderShift(profileShift, configuredShift, reminderShift) {
  if (reminderShift !== 'Morning' && reminderShift !== 'Evening') return false;
  if (profileShift === 'Both' || profileShift === reminderShift) return true;
  const hasConfiguredShift = configuredShift === 'Morning' || configuredShift === 'Evening';
  return !hasConfiguredShift && (profileShift == null || profileShift === '');
}

export function isScheduledChecklistTask(task, date = new Date(), { includeHourly = false } = {}) {
  if (!task || task.is_active === false || task.active === false) return false;
  if (task.task_type === 'inventory_request' || task.task_type === 'inventory_count') return false;
  const frequency = String(task.frequency || 'daily').trim().toLowerCase();
  if (frequency === 'hourly') return includeHourly;
  const today = riyadhDateParts(date);
  if (frequency === 'daily') return true;
  if (frequency === 'weekly') {
    if (Array.isArray(task.days_of_week) && task.days_of_week.length > 0) {
      return task.days_of_week.some(day => Number.isInteger(day) && day >= 0 && day <= 6 && day === today.weekday);
    }
    return Number(task.day_of_week) === today.weekday;
  }
  if (frequency === 'monthly') {
    const lastDay = new Date(Date.UTC(today.year, today.month, 0)).getUTCDate();
    const requestedDay = Number(task.day_of_month);
    return Number.isFinite(requestedDay) && today.day === Math.min(requestedDay, lastDay);
  }
  return false;
}

/** @param {any} branch @param {Date|string|number} [asOf] */
export function isBranchOperational(branch, asOf = new Date()) {
  if (!branch || typeof branch !== 'object') return false;
  const status = branch.lifecycle_status;
  if (status == null || status === '') return true;
  if (status === 'operational') return true;
  // A planned opening date is informational only; scheduled work starts after
  // the owner explicitly changes the branch lifecycle to operational.
  return false;
}

export function templateBranchIds(task) {
  const linkedIds = Array.isArray(task?.checklist_template_branches)
    ? task.checklist_template_branches.map(link => link?.branch_id).filter(Boolean)
    : [];
  const uniqueIds = [...new Set(linkedIds.map(String))];
  return uniqueIds.length ? uniqueIds : (task?.branch_id ? [String(task.branch_id)] : []);
}

export function templateAppliesToBranch(task, branchId) {
  const branchIds = templateBranchIds(task);
  if (branchIds.length) return branchId != null && branchIds.includes(String(branchId));
  return task?.branch_id == null;
}

export function isChecklistComplete(status) {
  return ['completed', 'complete', 'done', 'finished', 'مكتمل', 'منفذ', 'منجز']
    .includes(String(status || '').trim().toLowerCase());
}

function taskMatchesBranchAndShift(task, branchId, shiftType, date) {
  if (!isScheduledChecklistTask(task, date)) return false;
  if (!templateAppliesToBranch(task, branchId)) return false;
  return task.shift_type === 'Both' || task.shift_type === shiftType;
}

function logMatchesTaskOccurrence(log, task, { branchId, shiftType, date, executedBy = null }) {
  if (!log || String(log.template_id) !== String(task.id) || log.branch_id !== branchId) return false;
  if (String(log.execution_date || '').slice(0, 10) !== String(date).slice(0, 10)) return false;
  if (executedBy && log.executed_by !== executedBy) return false;
  if (log.shift_type) return log.shift_type === shiftType;
  // سجلات Both القديمة بلا وردية لا تنسب إلى أي وردية حتى لا تحتسب مرتين.
  return task.shift_type !== 'Both' && task.shift_type === shiftType;
}

export function buildChecklistShiftSummary(templates, logs, { branchId, shiftType, date }) {
  const tasks = (templates || []).filter(task => taskMatchesBranchAndShift(task, branchId, shiftType, date));
  const categories = new Map();
  for (const task of tasks) {
    const category = task.category || 'غير مصنف';
    const row = categories.get(category) || { category, total: 0, done: 0 };
    row.total += 1;
    if ((logs || []).some(log => logMatchesTaskOccurrence(log, task, { branchId, shiftType, date }) && isChecklistComplete(log.status))) row.done += 1;
    categories.set(category, row);
  }
  return [...categories.values()].sort((a, b) => a.category.localeCompare(b.category, 'ar'));
}

/** @param {Date|number} value */
function riyadhDateString(value) {
  const { year, month, day } = riyadhDateParts(value);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function reportSalesValue(report) {
  const raw = report?.total_sales;
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Keep the newest report per branch/date/shift; ID ascending breaks timestamp ties deterministically. */
export function dedupeDailyReports(reports) {
  const groups = new Map();
  for (const report of Array.isArray(reports) ? reports : []) {
    const key = JSON.stringify([
      report?.branch_id ?? null,
      String(report?.report_date ?? '').slice(0, 10),
      report?.shift_type ?? null,
    ]);
    const current = groups.get(key);
    if (!current) {
      groups.set(key, { report, duplicateCount: 0 });
      continue;
    }
    current.duplicateCount += 1;
    const candidateTime = Date.parse(report?.created_at || '');
    const currentTime = Date.parse(current.report?.created_at || '');
    const normalizedCandidateTime = Number.isFinite(candidateTime) ? candidateTime : Number.NEGATIVE_INFINITY;
    const normalizedCurrentTime = Number.isFinite(currentTime) ? currentTime : Number.NEGATIVE_INFINITY;
    if (normalizedCandidateTime > normalizedCurrentTime || (
      normalizedCandidateTime === normalizedCurrentTime &&
      String(report?.id ?? '').localeCompare(String(current.report?.id ?? '')) < 0
    )) current.report = report;
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, value]) => value);
}

/**
 * @param {Array<any>} templates
 * @param {Array<any>} logs
 * @param {Array<any>} reports
 * @param {{branchId?: string|null, shiftTypes?: string[], date?: Date|string|number}} [options]
 */
export function buildBranchPerformanceKpis(templates, logs, reports, { branchId, shiftTypes = SHIFTS, date } = {}) {
  const shifts = (Array.isArray(shiftTypes) ? shiftTypes : []).filter(shift => SHIFTS.includes(shift));
  const dateString = date == null ? riyadhDateString(new Date()) : (date instanceof Date || typeof date === 'number')
    ? riyadhDateString(date)
    : String(date).slice(0, 10);
  const occurrenceDate = dateString;

  const reportShifts = shifts.map(shiftType => {
    const matching = (reports || []).filter(report =>
      String(report?.branch_id) === String(branchId) && report?.shift_type === shiftType &&
      (!dateString || String(report?.report_date || '').slice(0, 10) === dateString)
    );
    const canonical = dedupeDailyReports(matching);
    const reportsForShift = canonical.map(row => row.report);
    const salesValues = reportsForShift.map(reportSalesValue).filter(value => value !== null);
    return {
      shiftType,
      submitted: reportsForShift.length > 0,
      reportCount: reportsForShift.length,
      duplicateReportCount: canonical.reduce((sum, row) => sum + row.duplicateCount, 0),
      sales: salesValues.length ? salesValues.reduce((sum, value) => sum + value, 0) : null,
      salesReportCount: salesValues.length,
    };
  });

  const checklistByShift = shifts.map(shiftType => {
    const rows = buildChecklistShiftSummary(templates, logs, { branchId, shiftType, date: occurrenceDate });
    return {
      shiftType,
      total: rows.reduce((sum, row) => sum + row.total, 0),
      done: rows.reduce((sum, row) => sum + row.done, 0),
    };
  });
  const checklistTotal = checklistByShift.reduce((sum, row) => sum + row.total, 0);
  const checklistDone = checklistByShift.reduce((sum, row) => sum + row.done, 0);
  const deliveredShifts = reportShifts.filter(row => row.submitted).length;
  const salesRows = reportShifts.filter(row => row.sales !== null);
  const duplicateReportCount = reportShifts.reduce((sum, row) => sum + row.duplicateReportCount, 0);

  return {
    reportShifts,
    deliveredShifts,
    expectedShifts: shifts.length,
    sales: salesRows.length ? salesRows.reduce((sum, row) => sum + row.sales, 0) : null,
    salesReportCount: reportShifts.reduce((sum, row) => sum + row.salesReportCount, 0),
    deliveredReportCount: reportShifts.reduce((sum, row) => sum + row.reportCount, 0),
    duplicateReportCount,
    checklistByShift,
    checklist: {
      total: checklistTotal,
      done: checklistDone,
      pending: checklistTotal - checklistDone,
    },
  };
}

/**
 * @param {Array<any>} templates
 * @param {Array<any>} logs
 * @param {any} employee
 * @param {{branchId?: string|null, shiftType?: string|null, date?: Date|string|number, categories?: string[]|null}} [options]
 */
export function buildPendingEmployeeTasks(templates, logs, employee, {
  branchId, shiftType = null, date, categories = null
} = {}) {
  if (!employee || !branchId) return [];
  const employeeShift = employee.shift_type === 'Morning' || employee.shift_type === 'Evening'
    ? [employee.shift_type]
    : SHIFTS;
  const shifts = shiftType ? [shiftType] : employeeShift;
  const assignedCategories = Array.isArray(categories) && categories.length
    ? categories
    : (ROLE_CATEGORY[employee.role] ? [ROLE_CATEGORY[employee.role]] : []);
  const pending = [];
  for (const shift of shifts) {
    for (const task of templates || []) {
      if (!taskMatchesBranchAndShift(task, branchId, shift, date)) continue;
      if (!assignedCategories.includes(task.category)) continue;
      const complete = (logs || []).some(log =>
        logMatchesTaskOccurrence(log, task, { branchId, shiftType: shift, date }) &&
        isChecklistComplete(log.status)
      );
      if (!complete) pending.push({ task, shiftType: shift });
    }
  }
  return pending;
}

/**
 * @param {Array<any>} templates
 * @param {Array<any>} logs
 * @param {{branchId?: string|null, shiftType?: string|null, date?: Date|string|number, categories?: string[]|null}} [options]
 */
export function buildPendingBranchShiftTasks(templates, logs, {
  branchId, shiftType, date, categories = null
} = {}) {
  if (!branchId || !SHIFTS.includes(shiftType)) return [];
  const assignedCategories = Array.isArray(categories) && categories.length ? categories : null;
  const pending = [];
  for (const task of templates || []) {
    if (!taskMatchesBranchAndShift(task, branchId, shiftType, date)) continue;
    if (assignedCategories && !assignedCategories.includes(task.category)) continue;
    const complete = (logs || []).some(log =>
      logMatchesTaskOccurrence(log, task, { branchId, shiftType, date }) && isChecklistComplete(log.status)
    );
    if (!complete) pending.push({ task, shiftType });
  }
  return pending;
}

export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

/** @param {any} request @param {(candidate: string) => Promise<boolean>|boolean} verifySecret */
export async function authorizeAutomationRequest(request, verifySecret) {
  if (!request || request.method !== 'POST' || typeof verifySecret !== 'function') return false;
  const candidate = request.headers?.get('x-zam-automation-secret');
  if (typeof candidate !== 'string' || candidate.length !== 64) return false;
  try {
    return await verifySecret(candidate) === true;
  } catch {
    return false;
  }
}

export function occurrenceDateForSchedule(schedule, current, currentDate) {
  const base = scheduledDateForTime(
    schedule?.send_time, current, currentDate,
    schedule?.report_type === 'missed_report_alert' || schedule?.report_type === 'supervisor_task_reminder'
      ? SCHEDULED_AUTOMATION_GRACE_MINUTES : 7,
  );
  const [hour] = String(schedule?.send_time ?? '').split(':').slice(0, 1).map(Number);
  // Post-midnight summaries/alerts close the previous operational day, even
  // when they cover both shifts and carry no explicit Evening shift_type
  // (e.g. the 03:15 manager summary must report yesterday, not today).
  const closesPreviousDay = schedule?.shift_type === 'Evening'
    || ['manager_reports_summary', 'checklist_summary', 'missed_report_alert'].includes(schedule?.report_type);
  // The 07:00 management report covers all of yesterday's shifts.
  const morningCloseHour = schedule?.report_type === 'manager_reports_summary' ? 24 : 5;
  if (closesPreviousDay && Number.isInteger(hour) && hour < morningCloseHour && base === currentDate) {
    const date = new Date(`${currentDate}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  }
  return base;
}

// Data fetches must cover yesterday whenever a schedule due now closes the
// previous operational day (03:00 evening checklist, 07:00 manager summary),
// not only for schedules that straddle midnight.
export function needsPreviousDateDataForSchedules(schedules, current, currentDate, noEarlyTypes = new Set()) {
  return (schedules || []).some(schedule => {
    const due = noEarlyTypes.has(schedule?.report_type)
      ? isScheduledTimeDue(schedule?.send_time, current)
      : timeMatches(schedule?.send_time, current);
    return due && occurrenceDateForSchedule(schedule, current, currentDate) < currentDate;
  });
}

// End-of-shift inventory is a direct link, not a checkbox, so summaries
// derive it from inventory_requests records for the work day instead of a
// tick. «هذه الوردية» in the agreed wording means the whole work day.
export const NO_INVENTORY_OPERATIONS_MESSAGE = 'لا توجد عمليات جرد مسجلة في هذة الوردية';

// Work-day window in Asia/Riyadh, matching the shift boundaries already used
// here (operationalShiftAtRiyadhTime) and in assets/checklist-schedule.js:
// opening 05:30 on the work date until closing 02:30 after midnight, so an
// evening inventory saved at 01:00 belongs to the previous work day that the
// 03:00 / 07:00 summaries close, not to the new calendar day.
export function inventoryWorkDayWindow(date) {
  const dateString = String(date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return null;
  const start = new Date(`${dateString}T05:30:00+03:00`);
  const end = new Date(start.getTime() + 21 * 60 * 60 * 1000); // next day 02:30 Riyadh
  if (!Number.isFinite(start.getTime())) return null;
  return { start: start.toISOString(), end: end.toISOString() };
}

export function countInventoryRequestsForWorkDay(requests, { branchId, date } = {}) {
  const window = inventoryWorkDayWindow(date);
  if (!window || branchId == null) return 0;
  const startMs = Date.parse(window.start);
  const endMs = Date.parse(window.end);
  return (requests || []).filter(request => {
    if (String(request?.branch_id) !== String(branchId)) return false;
    const createdMs = Date.parse(request?.created_at || '');
    return Number.isFinite(createdMs) && createdMs >= startMs && createdMs < endMs;
  }).length;
}

export function inventorySummaryLine(requests, { branchId, date } = {}) {
  const count = countInventoryRequestsForWorkDay(requests, { branchId, date });
  return count > 0 ? `عمليات جرد مسجلة: ${count}` : NO_INVENTORY_OPERATIONS_MESSAGE;
}

export function missedReportShifts(schedule, current) {
  if (schedule?.shift_type === 'Morning' || schedule?.shift_type === 'Evening') return [schedule.shift_type];
  const minutes = current.getUTCHours() * 60 + current.getUTCMinutes();
  // Without an explicit shift, alert on the shift that has already ended:
  // morning ends 15:30, evening ends 02:30 the next day.
  if (minutes >= 930) return ['Morning'];
  if (minutes >= 150 && minutes < 930) return ['Evening'];
  return ['Evening'];
}
