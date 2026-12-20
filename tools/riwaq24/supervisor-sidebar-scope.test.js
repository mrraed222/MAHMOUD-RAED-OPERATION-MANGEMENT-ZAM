const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const shared = fs.readFileSync(path.join(root, 'assets/supabase-config.js'), 'utf8');
const expectedSidebarVersion = '20261220204000';

function walkHtml(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === '.git' || entry.name === 'node_modules') return [];
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return walkHtml(fullPath);
    return entry.isFile() && entry.name.endsWith('.html') ? [fullPath] : [];
  });
}

function requiredMatch(source, pattern, description) {
  const match = source.match(pattern);
  assert.ok(match, `${description} must remain defined in the shared sidebar source`);
  return match[0];
}

const navCatalog = requiredMatch(shared, /const ZAM_NAV_ITEMS = \[[\s\S]*?^\];/m, 'ZAM_NAV_ITEMS');
const ownerKeys = requiredMatch(shared, /const ZAM_OWNER_NAV_KEYS = new Set\(\[[\s\S]*?^\]\);/m, 'ZAM_OWNER_NAV_KEYS');
const filterFunction = requiredMatch(shared, /function filterZamNavItems\([^\n]*\) \{[\s\S]*?^\}/m, 'filterZamNavItems');
const labelFunction = requiredMatch(shared, /function zamSidebarItemLabel\([^\n]*\) \{[\s\S]*?^\}/m, 'zamSidebarItemLabel');
const navRuntime = vm.runInNewContext(
  `${navCatalog}\n${ownerKeys}\n${filterFunction}\n${labelFunction}\n({ filterZamNavItems, zamSidebarItemLabel, ZAM_NAV_ITEMS })`
);

function navKeys(role, permissions = {}, supervisorScope = null) {
  return new Set(Array.from(navRuntime.filterZamNavItems(role, permissions, supervisorScope), item => item.key));
}

test('all pages load the current shared sidebar cache-bust version', () => {
  const references = [];
  for (const file of walkHtml(root)) {
    const html = fs.readFileSync(file, 'utf8');
    for (const match of html.matchAll(/(?:\.\.\/)?assets\/supabase-config\.js\?v=(\d+)/g)) {
      references.push({ file: path.relative(root, file), version: match[1] });
    }
  }

  assert.ok(references.length >= 20, 'the shared sidebar should be included on the application pages');
  assert.deepEqual(
    [...new Set(references.map(reference => reference.version))],
    [expectedSidebarVersion],
    `every shared sidebar script URL must use v=${expectedSidebarVersion}`
  );
});

test('Supervisor sees the supervisor task destination, while scoped read pages require their existing scope flags', () => {
  const base = navKeys('Supervisor');
  for (const key of ['supervisor-checklist', 'supervisor-dashboard', 'inventory-requests', 'daily-report', 'branch-visits', 'employee-profile']) {
    assert.ok(base.has(key), `Supervisor baseline navigation must include ${key}`);
  }
  assert.equal(base.has('my-checklist'), false, 'employee-only daily checklist must not be substituted for Supervisor tasks');
  assert.equal(base.has('reports-log'), false, 'daily report history stays hidden without its supervisor scope');
  assert.equal(base.has('checklist-logs'), false, 'checklist history stays hidden without its supervisor scope');

  const scoped = navKeys('Supervisor', {}, {
    can_view_daily_reports: true,
    can_view_checklist_logs: true,
  });
  assert.ok(scoped.has('reports-log'));
  assert.ok(scoped.has('checklist-logs'));

  const genericPermissionsOnly = navKeys('Supervisor', { can_view_all_reports: true });
  assert.equal(genericPermissionsOnly.has('reports-log'), false, 'generic admin permissions must not bypass the dedicated Supervisor read scope');
  assert.equal(genericPermissionsOnly.has('checklist-logs'), false, 'generic admin permissions must not bypass the dedicated Supervisor read scope');

  for (const key of ['dashboard', 'branches', 'manage-templates', 'reports-monitor', 'analytics', 'automation-settings', 'permissions']) {
    assert.equal(base.has(key), false, `ungranted navigation item ${key} must remain hidden`);
  }
  assert.match(shared, /supervisorReportScope = await ZamAPI\.getSupervisorReportScope\(sessionProfile\.id\)/);
  assert.match(shared, /supervisorScopePerm: 'can_view_daily_reports'/);
  assert.match(shared, /supervisorScopePerm: 'can_view_checklist_logs'/);
});

test('the Supervisor task link has a clear label without broadening the employee task page', () => {
  const taskItem = navRuntime.ZAM_NAV_ITEMS.find(item => item.key === 'supervisor-checklist');
  const employeeTaskItem = navRuntime.ZAM_NAV_ITEMS.find(item => item.key === 'my-checklist');

  assert.equal(navRuntime.zamSidebarItemLabel(taskItem, 'Supervisor'), 'مهام المشرف');
  assert.equal(navRuntime.zamSidebarItemLabel(taskItem, 'Manager'), 'قوائم المهام');
  assert.deepEqual(Array.from(employeeTaskItem.roles), ['Barista', 'Kitchen', 'Waiter']);

  const staff = navKeys('Barista');
  assert.ok(staff.has('my-checklist'));
  assert.equal(staff.has('supervisor-checklist'), false);
  assert.equal(staff.has('supervisor-dashboard'), false);
});

test('Manager-specific report permissions remain independent of Supervisor read scopes', () => {
  const manager = navKeys('Manager', {
    can_view_analytics: true,
    can_view_checklist_logs: true,
    can_view_daily_checklist_summary: true,
  });
  for (const key of ['reports-log', 'checklist-logs', 'reports-monitor', 'analytics']) {
    assert.ok(manager.has(key), `Manager permission behavior must remain available for ${key}`);
  }
});
