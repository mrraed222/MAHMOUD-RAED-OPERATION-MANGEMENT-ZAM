const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const schedule = require('../assets/checklist-schedule.js');

const task = (overrides = {}) => ({
  id: 't1', task_title: 'مهمة عادية', category: 'مهام المشرفين',
  shift_type: 'Morning', task_type: 'standard', frequency: 'daily', ...overrides,
});
const report = task({ id: 'r', task_title: 'إقفال تقرير الشفت وإرساله' });
const inventory = task({ id: 'i', task_title: 'جرد نهاية الشفت وعمل الطلبيات', task_type: 'inventory_request' });
const fridge = task({ id: 'f', task_title: 'قراءة حرارة الثلاجات والفريزرات', task_type: 'fridge_temps' });

// 2026-12-29 is a Tuesday. Morning shift ends 15:30 Riyadh, grace to 16:30.
const during = new Date('2026-12-29T11:00:00+03:00');
const afterGrace = new Date('2026-12-29T17:43:00+03:00');

test('during shift all supervisor tasks visible', () => {
  for (const t of [task(), report, inventory, fridge]) {
    assert.equal(schedule.isSupervisorTaskVisible(t, 'Morning', during, {}), true, t.task_title);
  }
});

test('after shift+grace only report and inventory remain', () => {
  assert.equal(schedule.isSupervisorTaskVisible(task(), 'Morning', afterGrace, {}), false);
  assert.equal(schedule.isSupervisorTaskVisible(fridge, 'Morning', afterGrace, {}), false);
  assert.equal(schedule.isSupervisorTaskVisible(report, 'Morning', afterGrace, {}), true);
  assert.equal(schedule.isSupervisorTaskVisible(inventory, 'Morning', afterGrace, {}), true);
  assert.equal(schedule.isInventoryTaskVisible(inventory, afterGrace, {}, 'Morning'), true);
});

test('late submission flagged after shift end, same business day', () => {
  assert.equal(schedule.isLateSubmissionTime('Morning', during, {}), false);
  assert.equal(schedule.isLateSubmissionTime('Morning', afterGrace, {}), true);
  assert.equal(schedule.getShiftWindow('Morning', {}, afterGrace).businessDate, '2026-12-29');
});

test('daily report page links to inventory page before submit', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'daily-report', 'index.html'), 'utf8');
  assert.match(html, /id="inventory-report-link" href="\.\.\/inventory-requests\/index\.html"/);
  const sup = fs.readFileSync(path.join(__dirname, '..', 'supervisor-checklist', 'index.html'), 'utf8');
  assert.match(sup, /تسليم متأخر/);
  assert.match(sup, /isSupervisorTaskVisible/);
});
