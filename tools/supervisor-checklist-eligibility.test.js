const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261221153120_allow_supervisor_own_category_checklist_eligibility.sql'),
  'utf8',
);
const functionStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.can_employee_execute_checklist_template(');
assert.notEqual(functionStart, -1, 'checklist eligibility function must be replaced');
const functionEnd = migration.indexOf('$function$;', functionStart) + '$function$;'.length;
const execution = migration.slice(functionStart, functionEnd);

test('Supervisor own-category access is limited to the three built-in categories', () => {
  const standardStart = execution.indexOf("COALESCE(t.task_type, 'standard') NOT IN ('inventory_request', 'inventory_count')");
  assert.ok(standardStart >= 0, 'standard task rule must stay separate from protected inventory task types');
  const supervisorRule = "p.role = 'Supervisor'\n              AND t.category IN ('المشرف', 'إشراف', 'مهام المشرفين')";
  const supervisorStart = execution.indexOf(supervisorRule);
  assert.ok(supervisorStart > standardStart, 'Supervisor category rule must remain inside the standard-task path');
  assert.equal(execution.indexOf(supervisorRule, supervisorStart + 1), -1, 'Supervisor category rule should occur once');
  assert.match(execution, /t\.is_active IS TRUE/);
  assert.match(execution, /p\.status = 'active'/);
  assert.match(execution, /p\.branch_id = p_branch_id/);
  assert.match(execution, /b\.lifecycle_status IS DISTINCT FROM 'planned'/);
  assert.match(execution, /p_shift_type IN \('Morning', 'Evening'\)/);
  assert.match(execution, /COALESCE\(t\.frequency, 'daily'\) <> 'hourly'/);
  assert.match(execution, /t\.branch_id IS NULL OR t\.branch_id = p_branch_id/);
});

test('inventory role gates and existing function ACL remain unchanged', () => {
  const countStart = execution.indexOf("COALESCE(t.task_type, 'standard') = 'inventory_count'");
  const requestStart = execution.indexOf("COALESCE(t.task_type, 'standard') = 'inventory_request'");
  const standardStart = execution.indexOf("COALESCE(t.task_type, 'standard') NOT IN ('inventory_request', 'inventory_count')");
  assert.ok(countStart >= 0 && requestStart > countStart && standardStart > requestStart);
  const countRule = execution.slice(countStart, requestStart);
  const requestRule = execution.slice(requestStart, standardStart);
  assert.match(countRule, /p\.role = 'Supervisor'/);
  assert.doesNotMatch(countRule, /p\.role\s+IN\s*\(/);
  assert.match(requestRule, /p\.role IN \('Owner', 'Admin', 'Supervisor'\)/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.can_employee_execute_checklist_template\(uuid, uuid, text\) FROM PUBLIC, anon;/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.can_employee_execute_checklist_template\(uuid, uuid, text\) TO authenticated;/);
});
