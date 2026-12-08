const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const config = fs.readFileSync(path.join(root, 'assets/supabase-config.js'), 'utf8');
const analytics = fs.readFileSync(path.join(root, 'analytics/index.html'), 'utf8');
const dashboard = fs.readFileSync(path.join(root, 'dashboard/index.html'), 'utf8');

function method(name) {
  const start = config.indexOf(`    async ${name}(`);
  const end = config.indexOf('\n    },', start);
  assert.ok(start >= 0 && end > start, `method ${name} is present`);
  return config.slice(start, end + 6).trim();
}

test('shift issue filters use the parent report branch and report date', async () => {
  const calls = [];
  const query = {};
  for (const name of ['select', 'order', 'eq', 'gte', 'lte']) {
    query[name] = (...args) => { calls.push([name, ...args]); return query; };
  }
  const api = vm.runInNewContext(`({${method('getShiftIssues')}})`, {
    zamClient: { from: table => { calls.push(['from', table]); return query; } },
    readAllRows: fn => fn(),
  });
  await api.getShiftIssues({ branchId: 'branch-1', dateFrom: '2026-11-01', dateTo: '2026-11-23' });
  assert.deepEqual(calls[0], ['from', 'shift_issues']);
  assert.match(calls.find(call => call[0] === 'select')[1], /daily_reports!inner\(branch_id, report_date, shift_type, branches\(name\)\)/);
  assert.ok(calls.some(call => call[0] === 'eq' && call[1] === 'daily_reports.branch_id' && call[2] === 'branch-1'));
  assert.ok(calls.some(call => call[0] === 'gte' && call[1] === 'daily_reports.report_date' && call[2] === '2026-11-01'));
  assert.ok(calls.some(call => call[0] === 'lte' && call[1] === 'daily_reports.report_date' && call[2] === '2026-11-23'));
  assert.ok(!calls.some(call => ['eq', 'gte', 'lte'].includes(call[0]) && call[1] === 'branch_id'));
});

test('empty Manager scope does not look up branch membership and writes use the server RPC', async () => {
  const reads = [];
  const rpcCalls = [];
  const query = {
    select(columns) { this.columns = columns; return this; },
    in() { return this; },
    limit() { return this; },
    abortSignal() { return this; },
    then(resolve, reject) { return Promise.resolve({ data: [], error: null }).then(resolve, reject); },
  };
  const api = vm.runInNewContext(`({${method('getManagerReportScopes')},${method('saveManagerReportScope')}})`, {
    zamClient: {
      from(table) { reads.push(table); return query; },
      rpc(name, args) { rpcCalls.push({ name, args }); return Promise.resolve({ error: null }); },
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await api.getManagerReportScopes())), {});
  assert.deepEqual(reads, ['manager_report_scopes']);
  await api.saveManagerReportScope('p', 'branches', 'all');
  assert.deepEqual(rpcCalls.map(call => call.name), ['save_manager_report_scope']);
  assert.deepEqual(JSON.parse(JSON.stringify(rpcCalls[0].args)), {
    p_profile_id: 'p', p_manager_type: 'branches', p_scope_mode: 'all', p_branch_ids: [],
    p_can_view_daily_checklist_summary: false, p_can_view_checklist_logs: false,
    p_can_view_visit_reports: false, p_can_view_analytics: false,
  });
});

test('analytics prevents Manager requests without configured scope and waits for authorization', () => {
  assert.match(analytics, /let analyticsAuthorized = false/);
  assert.match(analytics, /async function applyFilters\(\) \{\s*if \(!analyticsAuthorized\) return/);
  assert.match(analytics, /await ZamAPI\.requireAdminPerm\(permission\)[\s\S]*?currentUser\.role === 'Manager'[\s\S]*?MANAGER_SCOPE_UNCONFIGURED[\s\S]*?await loadBranches\(\)/);
  assert.match(analytics, /error\?\.code === 'MANAGER_SCOPE_UNCONFIGURED' \? error\.message/);
  assert.match(dashboard, /from\('shift_issues'\)\.select\('id, created_at, daily_reports!inner\(branch_id\)'\)/);
  assert.doesNotMatch(dashboard, /from\('shift_issues'\)\.select\('id, branch_id'\)/);
});
