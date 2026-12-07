const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const api = fs.readFileSync(path.join(root, 'assets', 'supabase-config.js'), 'utf8');
const page = fs.readFileSync(path.join(root, 'manage-templates', 'index.html'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase', 'migrations', '20261118182000_consolidate_checklist_template_groups.sql'), 'utf8');
const reorderMigration = fs.readFileSync(path.join(root, 'supabase', 'migrations', '20261130155828_20261130165000_atomic_checklist_template_group_reorder.sql'), 'utf8');

const branchHelper = api.match(/function zamTemplateBranchIds\(template\) \{[\s\S]*?\n\}/);
assert.ok(branchHelper, 'template branch helper must remain available');
const functionStart = page.indexOf('function collapseActiveTemplateGroups(templates) {');
const functionEnd = page.indexOf('\n\nasync function loadTemplates()', functionStart);
assert.ok(functionStart >= 0 && functionEnd > functionStart, 'active-template grouping helper must be present');
const groupingFunction = page.slice(functionStart, functionEnd);
const context = vm.createContext({});
vm.runInContext(`${branchHelper[0]}\n${groupingFunction}\nthis.collapseActiveTemplateGroups = collapseActiveTemplateGroups; this.moveTemplateCard = moveTemplateCard; this.templateReorderSegment = templateReorderSegment;`, context);

function host(value) {
  return JSON.parse(JSON.stringify(value));
}

const base = {
  task_title: 'فحص الطاولات', category: 'الصالة', shift_type: 'Morning',
  instructions: 'فحص وتنظيف', requires_photo: true, target_time: '08:00:00',
  frequency: 'weekly', day_of_week: 1, days_of_week: [1, 3], day_of_month: null,
  allows_notes: true, task_type: 'standard', sort_order: 4, is_active: true,
};

test('exact active definitions across branches render as one grouped card with unioned scope', () => {
  const grouped = host(context.collapseActiveTemplateGroups([
    { ...base, id: 'b', branch_id: 'branch-b', created_at: '2026-11-02', checklist_template_branches: [] },
    { ...base, id: 'a', branch_id: 'branch-a', created_at: '2026-11-01', checklist_template_branches: [] },
  ]));
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].groupTemplateIds, ['a', 'b']);
  assert.deepEqual(grouped[0].groupBranchIds, ['branch-a', 'branch-b']);
  assert.equal(grouped[0].id, 'a', 'primary id selection must be deterministic');
});

test('different recurrence, instructions, shift, or global scope are not merged', () => {
  const variants = [
    { ...base, id: 'base', branch_id: 'branch-a' },
    { ...base, id: 'frequency', branch_id: 'branch-b', frequency: 'daily' },
    { ...base, id: 'instructions', branch_id: 'branch-c', instructions: 'ملاحظة مختلفة' },
    { ...base, id: 'shift', branch_id: 'branch-d', shift_type: 'Evening' },
    { ...base, id: 'global', branch_id: null, checklist_template_branches: [] },
  ];
  const grouped = host(context.collapseActiveTemplateGroups(variants));
  assert.equal(grouped.length, 5);
});

test('branch-specific equipment templates remain separate for their existing single-branch controls', () => {
  const templates = [
    { ...base, id: 'fridge-a', branch_id: 'branch-a', task_type: 'fridge_temps' },
    { ...base, id: 'fridge-b', branch_id: 'branch-b', task_type: 'fridge_temps' },
  ];
  assert.equal(context.collapseActiveTemplateGroups(templates).length, 2);
});

test('group editing and archiving use atomic RPCs without deleting historical template rows or logs', () => {
  assert.match(page, /saveTemplateGroupWithBranches\(editingTemplateIds, payload, selectedBranchIds, allBranches\)/);
  assert.match(page, /deleteTemplateGroup\(templateIds\)/);
  assert.match(api, /save_checklist_template_group_with_branches/);
  assert.match(api, /archive_checklist_template_group/);
  assert.match(migration, /public\.save_checklist_template_with_branches\(/);
  assert.match(migration, /SET is_active = false/);
  assert.match(migration, /has_admin_permission\('templates'\)/);
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /NOTIFY pgrst, 'reload schema'/);
  assert.doesNotMatch(migration, /DELETE\s+FROM\s+public\.checklist_templates|DELETE\s+FROM\s+public\.checklist_logs|TRUNCATE/i);
  assert.match(migration, /لا يمكن دمج قوالب تختلف إعداداتها/);
});

test('active drag ordering is scoped by category, shift, and recurrence and remains permission-gated', () => {
  assert.match(page, /data-order-scope=/);
  assert.match(page, /canReorderTemplates && !archived && !isConfiguredRestroomTask/);
  assert.match(page, /class="template-drag-handle"/);
  assert.doesNotMatch(page, /reorder-task-btn/);
  assert.match(page, /touch-action:none/);
  assert.match(page, /function templateReorderSegment\(scope, card\)/);
  assert.match(page, /container\.addEventListener\('pointerdown'/);
  assert.match(page, /container\.addEventListener\('focusout'/);
  assert.match(page, /window\.addEventListener\('pointermove'/);
  assert.match(page, /window\.addEventListener\('pointerup'/);
  assert.match(page, /window\.addEventListener\('pointercancel'/);
  assert.match(page, /window\.addEventListener\('lostpointercapture'/);
  assert.match(page, /window\.addEventListener\('blur'/);
  assert.match(page, /Window listeners below provide the fallback/);
  assert.match(page, /event\.key === ' ' \|\| event\.key === 'Enter'/);
  assert.match(page, /event\.key !== 'ArrowUp' && event\.key !== 'ArrowDown'/);
  assert.match(page, /event\.key === 'Escape'/);
  assert.match(page, /const reorderBlocked = !!query \|\| frequency !== 'all'/);
  assert.match(page, /button\.disabled = reorderBlocked \|\| siblingCount < 2/);
  assert.match(page, /updateTemplateSortOrder\(orderedGroups\)/);
  assert.match(page, /templateIds: group\.groupTemplateIds \|\| \[group\.id\]/);
  assert.match(api, /hasTemplateWritePermission/);
  assert.match(api, /rpc\('has_admin_permission', \{ perm: 'templates' \}\)/);
  assert.match(api, /rpc\('reorder_checklist_template_groups'/);
  assert.match(api, /Number\(data\) !== templateIds\.length/);
  assert.match(reorderMigration, /public\.has_admin_permission\('templates'\)/);
  assert.match(reorderMigration, /GET DIAGNOSTICS v_updated_count = ROW_COUNT/);
  assert.match(reorderMigration, /v_updated_count <> v_expected[\s\S]*?أُلغي الترتيب بالكامل/);
  assert.match(reorderMigration, /REVOKE ALL ON FUNCTION public\.reorder_checklist_template_groups/);
  assert.match(reorderMigration, /GRANT EXECUTE ON FUNCTION public\.reorder_checklist_template_groups[\s\S]*?TO authenticated/);
  assert.doesNotMatch(reorderMigration, /CREATE POLICY|ALTER TABLE[\s\S]*?ROW LEVEL SECURITY/i);
  assert.match(page, /!archived && !isConfiguredRestroomTask/);
  assert.match(page, /تعذّر تأكيد حفظ الترتيب\. أُعيد تحميل الحالة من الخادم/);
  assert.match(page, /catch \(error\)[\s\S]*?await loadTemplates\(\);/);
});

function mockOrderScope(ids, movable = ids.map(() => true)) {
  const scope = {
    children: [],
    querySelectorAll(selector) {
      assert.equal(selector, ':scope > [data-template-card]');
      return this.children.slice();
    },
    insertBefore(node, reference) {
      if (node === reference) return node;
      const oldIndex = this.children.indexOf(node);
      if (oldIndex >= 0) this.children.splice(oldIndex, 1);
      const index = reference == null ? this.children.length : this.children.indexOf(reference);
      this.children.splice(index < 0 ? this.children.length : index, 0, node);
      node.parentElement = this;
      return node;
    },
  };
  const cards = ids.map((id, index) => {
    const card = {
      id,
      parentElement: scope,
      querySelector(selector) { return selector === '.template-drag-handle' && movable[index] ? {} : null; },
      get nextSibling() {
        const position = scope.children.indexOf(this);
        return position >= 0 ? scope.children[position + 1] || null : null;
      },
    };
    scope.children.push(card);
    return card;
  });
  return { scope, cards };
}

test('drag movement changes order only within its parent and its contiguous reorderable segment', () => {
  const { scope, cards } = mockOrderScope(['a', 'b', 'c', 'd']);
  assert.equal(context.moveTemplateCard(cards[0], cards[2], 'after'), true);
  assert.deepEqual(scope.children.map(card => card.id), ['b', 'c', 'a', 'd']);
  assert.equal(context.moveTemplateCard(cards[3], cards[1], 'before'), true);
  assert.deepEqual(scope.children.map(card => card.id), ['d', 'b', 'c', 'a']);
  assert.equal(context.moveTemplateCard(cards[0], cards[0], 'before'), false);

  const otherScope = mockOrderScope(['other']).cards[0];
  assert.equal(context.moveTemplateCard(cards[0], otherScope, 'before'), false);

  const split = mockOrderScope(['first', 'second', 'fixed', 'fourth', 'fifth'], [true, true, false, true, true]);
  assert.deepEqual(Array.from(context.templateReorderSegment(split.scope, split.cards[1]), card => card.id), ['first', 'second']);
  assert.deepEqual(Array.from(context.templateReorderSegment(split.scope, split.cards[3]), card => card.id), ['fourth', 'fifth']);
});

test('every before/after move preserves the dragged card and matches the expected order', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  for (const source of ids) for (const target of ids) for (const position of ['before', 'after']) {
    if (source === target) continue;
    const { scope, cards } = mockOrderScope(ids);
    const card = cards[ids.indexOf(source)];
    const insertBefore = scope.insertBefore;
    scope.insertBefore = function (node, reference) {
      assert.notEqual(node, card, 'the captured/focused card must not be moved');
      return insertBefore.call(this, node, reference);
    };
    const expected = ids.filter(id => id !== source);
    const targetIndex = expected.indexOf(target);
    expected.splice(targetIndex + (position === 'after' ? 1 : 0), 0, source);
    assert.equal(context.moveTemplateCard(card, cards[ids.indexOf(target)], position), true);
    assert.deepEqual(scope.children.map(item => item.id), expected, `${source} ${position} ${target}`);
  }
});

test('supervisor and employee interfaces use stored order while keeping weekly tasks separate', () => {
  const supervisor = fs.readFileSync(path.join(root, 'supervisor-checklist', 'index.html'), 'utf8');
  const employee = fs.readFileSync(path.join(root, 'my-checklist', 'index.html'), 'utf8');
  assert.match(supervisor, /Number\(a\.sort_order\) \|\| 0\) - \(Number\(b\.sort_order\) \|\| 0\)/);
  assert.doesNotMatch(supervisor, /target_time \|\| '99:99'/);
  assert.match(employee, /Number\(a\.sort_order\) \|\| 0\) - \(Number\(b\.sort_order\) \|\| 0\)/);
  assert.match(employee, /const weekly = sorted\.filter\(task => task\.frequency === 'weekly'\)/);
});
