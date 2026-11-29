const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ZamChecklistSchedule = require('../../assets/checklist-schedule.js');

const source = fs.readFileSync(path.join(__dirname, '../../supervisor-dashboard/index.html'), 'utf8');

test('dashboard prioritizes follow-up and keeps concise branch/shift context', () => {
  const positions = [source.indexOf('id="dashboard-title"'), source.indexOf('id="visit-actions-heading"'), source.indexOf('id="report-status"'), source.indexOf('id="stat-team"'), source.indexOf('id="team-grid"'), source.indexOf('id="restroom-hourly-panel"'), source.indexOf('id="category-grid"'), source.indexOf('id="notes-list"')];
  assert.ok(positions.every(p => p >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.match(source, /متابعة القراءة فقط/);
  assert.match(source, /id="dashboard-shift-context"/);
  assert.doesNotMatch(source, /id="refresh-dashboard"/);
  assert.doesNotMatch(source, /ملخص تقدم الفريق والتقرير والتكليفات المفتوحة|تكليفات الزيارات المفتوحة المسندة لهذا الفرع/);
});

test('role guards, branch/shift APIs, query limits and action payloads remain unchanged', () => {
  assert.match(source, /ZamSession\.requireAuth\('\.\.\/index\.html'\)/);
  assert.match(source, /\['Supervisor', 'Manager'\]\.includes\(currentUser\.role\)/);
  assert.match(source, /ZamBranchLifecycle\.isOperational\(branchRes\.data, now\)/);
  assert.match(source, /\.limit\(100\)/);
  assert.match(source, /\.limit\(30\)/);
  assert.match(source, /initialDashboardShift\(currentUser\)/);
  assert.match(source, /submit_visit_action_for_review/);
  assert.match(source, /p_action_id: activeVisitAction\.id,[\s\S]*p_completion_note: note/);
  assert.match(source, /href="\.\.\/daily-report\/index\.html"/);
  assert.match(source, /href="\.\.\/supervisor-checklist\/index\.html"/);
});

test('automatic refresh, retry, accessible visit modal, and independent empty states remain available', () => {
  assert.match(source, /window\.setInterval\(refreshDashboard, 60000\)/);
  assert.match(source, /document\.addEventListener\('visibilitychange',[\s\S]*?refreshDashboard\(\)/);
  assert.match(source, /\.retry-dashboard/);
  assert.match(source, /role="dialog" aria-modal="true"/);
  assert.match(source, /aria-hidden/);
  assert.match(source, /لا توجد مخالفات أو تكليفات مفتوحة/);
  assert.match(source, /لا توجد ملاحظات من الفريق حتى الآن/);
  assert.match(source, /لا توجد مهام مستحقة في هذه الوردية اليوم/);
  assert.doesNotMatch(source, /notif-bell-slot/);
});

test('branch dashboard builds its current-day notes query from the selected branch and Riyadh date', () => {
  const helperSource = source.match(/function currentBranchTeamNotesQuery\(branchId, now = new Date\(\)\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(helperSource, 'the current-day branch notes query must be defined');
  assert.match(source, /currentBranchTeamNotesQuery\(branchId, now\)/);
  assert.match(helperSource, /ZamChecklistSchedule\.riyadhDateString\(now\)/);
  assert.match(helperSource, /new Date\(`\$\{today\}T00:00:00\+03:00`\)/);
  assert.match(helperSource, /const noteWindowEnd = new Date\(noteWindowStart\.getTime\(\) \+ 24 \* 60 \* 60 \* 1000\)/);
  assert.match(helperSource, /\.eq\('branch_id', branchId\)/);
  assert.match(helperSource, /\.gte\('created_at', noteWindowStart\.toISOString\(\)\)\s*\.lt\('created_at', noteWindowEnd\.toISOString\(\)\)/);
  assert.match(source, /ملاحظات اليوم/);
  assert.doesNotMatch(source, /ملاحظات سابقة|olderNotes/);
});

test('current-day notes stay branch-scoped across branches and the UTC/Riyadh midnight boundary without deleting history', () => {
  const helperSource = source.match(/function currentBranchTeamNotesQuery\(branchId, now = new Date\(\)\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(helperSource, 'the query helper must be available for behavioral testing');
  assert.doesNotMatch(helperSource, /\.(?:insert|update|delete)\s*\(/,
    'the dashboard query must remain read-only so historic note rows stay stored');

  const branchIds = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333'
  ];
  const notes = branchIds.flatMap((branchId, index) => [
    { id: `${index}-previous-day`, branch_id: branchId, created_at: '2026-11-28T20:59:59.999Z' },
    { id: `${index}-current-start`, branch_id: branchId, created_at: '2026-11-28T21:00:00.000Z' },
    { id: `${index}-current-last`, branch_id: branchId, created_at: '2026-11-29T20:59:59.999Z' },
    { id: `${index}-next-start`, branch_id: branchId, created_at: '2026-11-29T21:00:00.000Z' }
  ]);
  const storedRowsBeforeQuery = notes.map(note => ({ ...note }));

  const runQuery = (branchId, now) => {
    const calls = [];
    const builder = {};
    for (const method of ['select', 'eq', 'gte', 'lt', 'order', 'limit']) {
      builder[method] = (...args) => { calls.push([method, ...args]); return builder; };
    }
    const zamClient = { from: table => { calls.push(['from', table]); return builder; } };
    const buildQuery = vm.runInNewContext(`(${helperSource})`, { ZamChecklistSchedule, zamClient, Date });
    buildQuery(branchId, new Date(now));
    return calls;
  };
  const rowsSelectedBy = calls => {
    const branchFilter = calls.find(([method]) => method === 'eq');
    const start = calls.find(([method]) => method === 'gte');
    const end = calls.find(([method]) => method === 'lt');
    assert.equal(branchFilter?.[1], 'branch_id');
    assert.ok(start && end, 'the query must include inclusive start and exclusive end bounds');
    return notes.filter(note => note.branch_id === branchFilter[2] &&
      Date.parse(note.created_at) >= Date.parse(start[2]) &&
      Date.parse(note.created_at) < Date.parse(end[2]));
  };

  const justBeforeRiyadhMidnight = new Date('2026-11-29T20:59:59.999Z');
  const atRiyadhMidnight = new Date('2026-11-29T21:00:00.000Z');
  assert.equal(ZamChecklistSchedule.riyadhDateString(justBeforeRiyadhMidnight), '2026-11-29');
  assert.equal(ZamChecklistSchedule.riyadhDateString(atRiyadhMidnight), '2026-11-30');

  branchIds.forEach((branchId, index) => {
    const todayQuery = runQuery(branchId, justBeforeRiyadhMidnight);
    assert.equal(todayQuery.find(([method]) => method === 'eq')?.[2], branchId,
      'the query must use the caller-selected branch ID, not a branch-specific constant');
    assert.equal(todayQuery.find(([method]) => method === 'gte')?.[2], '2026-11-28T21:00:00.000Z');
    assert.equal(todayQuery.find(([method]) => method === 'lt')?.[2], '2026-11-29T21:00:00.000Z');
    assert.deepEqual(rowsSelectedBy(todayQuery).map(note => note.id).sort(),
      [`${index}-current-start`, `${index}-current-last`].sort(),
      'yesterday and another branch’s notes must not be shown as today');

    const nextDayQuery = runQuery(branchId, atRiyadhMidnight);
    assert.equal(nextDayQuery.find(([method]) => method === 'gte')?.[2], '2026-11-29T21:00:00.000Z');
    assert.equal(nextDayQuery.find(([method]) => method === 'lt')?.[2], '2026-11-30T21:00:00.000Z');
    assert.deepEqual(rowsSelectedBy(nextDayQuery).map(note => note.id), [`${index}-next-start`],
      'the first Riyadh-midnight note belongs to the new local day');
  });

  assert.deepEqual(notes, storedRowsBeforeQuery, 'filtering display results must not mutate or delete historic rows');
  assert.ok(notes.some(note => note.id === '0-previous-day'), 'a historic note remains in the stored-row fixture');
});
