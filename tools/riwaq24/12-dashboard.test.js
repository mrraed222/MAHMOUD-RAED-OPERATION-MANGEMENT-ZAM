const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../dashboard/index.html'), 'utf8');
const authSource = fs.readFileSync(path.join(__dirname, '../../assets/supabase-config.js'), 'utf8');

test('dashboard preserves authorization and source contracts', () => {
  assert.match(source, /ZamSession\.requireAuth\('\.\.\/index\.html'\)/);
  assert.match(source, /\['Owner','Admin','Manager'\]\.includes\(currentUser\.role\)/);
  assert.match(source, /ZamAPI\.getBranches\(\)/);
  assert.match(source, /ZamAPI\.getTemplates\(\)/);
  assert.match(source, /from\('checklist_logs'\)/);
  assert.match(source, /from\('daily_reports'\)/);
  assert.match(source, /from\('shift_issues'\)/);
  assert.match(source, /from\('shift_issues'\)\.select\('id, created_at, daily_reports!inner\(branch_id\)'\)/);
  assert.match(source, /const branchId = row\.daily_reports\?\.branch_id/);
  assert.doesNotMatch(source, /from\('shift_issues'\)\.select\('id, branch_id'\)/,
    'shift_issues has no direct branch_id column; scope it through the related daily report');
  assert.match(source, /const branchPage = '\.\.\/supervisor-dashboard\/index\.html'/);
});

test('dashboard verifies the live Supabase session before branch data reads', () => {
  const loadAt = source.indexOf('async function loadDashboard()');
  const sessionAt = source.indexOf('await ZamAPI.requireLiveAuth(currentUser);', loadAt);
  const branchReadAt = source.indexOf('ZamAPI.getBranches()', loadAt);
  const logReadAt = source.indexOf("zamClient.from('checklist_logs')", loadAt);
  assert.notEqual(sessionAt, -1, 'dashboard must verify Supabase auth before loading');
  assert.ok(sessionAt < branchReadAt, 'the session check must precede branch data reads');
  assert.ok(sessionAt < logReadAt, 'the session check must precede checklist queries');

  const authStart = authSource.indexOf('async requireLiveAuth(');
  const authEnd = authSource.indexOf('async requireAdminPerm(', authStart);
  assert.notEqual(authStart, -1);
  assert.notEqual(authEnd, -1);
  const liveAuthImplementation = authSource.slice(authStart, authEnd);
  assert.match(liveAuthImplementation, /await zamClient\.auth\.getSession\(\)/);
  assert.match(liveAuthImplementation, /if \(error \|\| !authUser\)/);
  assert.match(liveAuthImplementation, /String\(authUser\.id\) !== String\(expectedProfile\.id\)/);

  const requireAuth = authSource.match(/requireAuth\(loginPath = '\.\.\/index\.html'\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(requireAuth);
  assert.match(requireAuth, /const profile = this\.get\(\)/);
  assert.doesNotMatch(requireAuth, /auth\.getSession/,
    'the stored profile check alone is not proof that Supabase auth is ready');
});

test('Owner session failure blocks data reads and shows unavailable KPIs instead of zeroes', async () => {
  const loadAt = source.indexOf('async function loadDashboard()');
  const loadEnd = source.indexOf('\n}\n\nfunction dashboardEscape', loadAt);
  assert.notEqual(loadAt, -1);
  assert.notEqual(loadEnd, -1);
  const loadFunction = source.slice(loadAt, loadEnd + 2);
  const metricIds = ['avg-completion', 'branch-count', 'today-sales', 'open-issues'];
  const metrics = new Map(metricIds.map(id => [id, { textContent: 'prior value' }]));
  const calls = [];
  const sessionFailure = Object.assign(new Error('no active session'), { code: 'ZAM_AUTH_SESSION_INVALID' });
  const context = {
    dashboardLoadGeneration: 0,
    dashboardRows: [],
    currentUser: { role: 'Owner' },
    cardsEl: { setAttribute() {}, innerHTML: '' },
    stateEl: { textContent: '' },
    ZamAPI: {
      async requireLiveAuth() { calls.push('session'); throw sessionFailure; },
      getBranches() { calls.push('branches'); throw new Error('data read must not run'); }
    },
    document: { getElementById(id) { return metrics.get(id) || { textContent: '' }; } },
    console: { error() {}, warn() {} },
    dashboardEscape(value) { return String(value); }
  };
  const loadDashboard = vm.runInNewContext(`(${loadFunction})`, context);
  await loadDashboard();

  assert.deepEqual(calls, ['session'], 'failed session verification must stop before data reads');
  for (const id of metricIds) assert.equal(metrics.get(id).textContent, 'غير متاح', `${id} must not show a stale or zero value`);
  assert.match(context.stateEl.textContent, /تعذّر التحقق من جلسة Supabase/);
  assert.match(context.cardsEl.innerHTML, /لم تُحمّل بيانات لوحة المتابعة/);
});

test('dashboard removes search, sorting and the full tools rectangle while preserving data loading and accessible feedback', () => {
  for (const removed of ['branch-search', 'branch-sort', 'dashboard-refresh', 'dashboard-tools', 'ابحث عن فرع', 'ترتيب الفروع', 'إعادة تحميل']) {
    assert.equal(source.includes(removed), false, `Removed dashboard control remains: ${removed}`);
  }
  assert.match(source, /loadDashboard\(\);/);
  assert.match(source, /عرض \$\{rows\.length\} من \$\{dashboardRows\.length\} فرعًا/);
  assert.match(source, /role="status" aria-live="polite"/);
  assert.match(source, /بعض البيانات غير متاحة/);
  assert.match(source, /تعذّر تحميل بيانات اللوحة/);
  assert.match(source, /لم نتمكن من تحميل قائمة الفروع أو القوالب/);
  assert.doesNotMatch(source, /aria-label="فتح تفاصيل \$\{branchName\}"/,
    'branch link must not mask its descendant performance labels with a generic accessible name');
  assert.match(source, /لا توجد فروع عاملة لعرضها وفق البيانات الحالية/);
});
