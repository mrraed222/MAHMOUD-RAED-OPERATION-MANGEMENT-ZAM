import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDailyReportPdf } from '../supabase/functions/send-report-copy/report-pdf.mjs';
import { buildReportEmailPayload } from '../supabase/functions/send-report-copy/report-email-payload.mjs';
import { buildChecklistSummary, buildShiftWindow } from '../supabase/functions/send-report-copy/checklist-summary.mjs';

const drawn = [];
const pages = [];
const boxes = [];
const embeddedFiles = [];
const registeredFonts = [];
const measured = [];
const fontState = { size: 12 };
const pdfMetadata = { creationDate: null, fileId: null };

class FakeJsPdf {
  constructor(options) {
    this.options = options;
    this.page = this.makePage();
    pages.push(this.page);
  }

  makePage() { return { number: pages.length + 1 }; }
  addFileToVFS(filename, base64) { embeddedFiles.push({ filename, base64 }); }
  addFont(filename, fontName, style) { registeredFonts.push({ filename, fontName, style }); }
  setCreationDate(value) { pdfMetadata.creationDate = value; }
  setFileId(value) { pdfMetadata.fileId = value; }
  setFont() {}
  setFontSize(size) { fontState.size = size; }
  setTextColor() {}
  setFillColor() {}
  rect() {}
  roundedRect(x, y, width, height, rx, ry, style) {
    boxes.push({ x, y, width, height, rx, ry, style, page: this.page.number });
  }
  addPage() { this.page = this.makePage(); pages.push(this.page); }
  getTextWidth(text) { measured.push(String(text)); return [...String(text)].length * fontState.size * 0.52; }
  text(text, x, y, options) { drawn.push({ text, x, y, options, page: this.page.number }); }
  setDrawColor() {}
  setLineWidth() {}
  line() {}
  output(type) {
    assert.equal(type, 'arraybuffer');
    return new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]).buffer;
  }
}

const fontBase64 = 'VEVTVF9GT05UX0JBU0U2NA==';
const longIssue = 'تأخر صيانة الثلاجة '.repeat(400) + 'App A refrigerator maintenance';
const longReview = `${'x'.repeat(1000)}MARKER_AFTER_900 ${'y'.repeat(12000)}MARKER_AFTER_12000`;
const pdfBytes = await buildDailyReportPdf({
  jsPDF: FakeJsPdf,
  fontBase64,
  logoDataUri: null,
  report: {
    id: '30000000-0000-4000-8000-000000000001',
    created_at: '2026-11-22T20:30:00.000Z',
    supervisor_name: 'محمود شريف',
    report_date: '2026-11-22',
    shift_type: 'Evening',
    total_sales: 1234.5,
    orders_count: 15,
    avg_ticket: 82.3,
    team_status: 'مكتمل',
    positive_reviews: 3,
    custom_fields: { 'ملاحظة إضافية': 'متابعة الطلبات عبر App A' },
  },
  branchName: 'زام الرئيسي',
  checklistSummary: {
    nonHourly: { scheduled: 36, completed: 30, incomplete: 6 },
    hourly: { completed: 12, notPerformed: 2 },
  },
  waste: [{ item_name: 'قهوة', quantity: 0.5, unit: 'كجم', reason: 'تالف' }],
  issues: [
    { issue_type: 'متابعة', description: longIssue, priority: 'عالية', action_taken: 'تم فتح بلاغ' },
    { issue_type: 'إجراء غير مكتمل', description: 'لم يسجل حل لهذه المشكلة', priority: 'منخفضة', action_taken: null },
  ],
  reviews: [
    { review_type: 'negative', comment_text: longReview, status: 'معلقة', action_taken: 'تم التواصل مع العميل' },
    { review_type: 'positive', comment_text: 'تعليق Google Maps إيجابي ضمن التقرير', status: 'مغلقة', action_taken: null },
  ],
  technicalIssues: [
    { id: 'issue-1', report_id: '30000000-0000-4000-8000-000000000001', title: 'عطل الشاشة', description: 'تحتاج إلى صيانة', source: 'manual', priority: 'high', status: 'open', created_at: 'وقت البلاغ', resolved_at: null, internal_comment: 'INTERNAL_COMMENT_SECRET_MARKER' },
    { id: 'issue-historical', report_id: null, title: 'بلاغ تاريخي يجب استبعاده', description: 'غير مرتبط' },
    { id: 'issue-other-report', report_id: '30000000-0000-4000-8000-000000000002', title: 'بلاغ تقرير آخر يجب استبعاده', description: 'رابط مختلف' },
  ],
});

assert.equal(Buffer.from(pdfBytes).subarray(0, 5).toString('ascii'), '%PDF-', 'builder should return serialized PDF bytes');
assert.ok(pages.length > 1, 'long report details should paginate');
assert.equal(pdfMetadata.creationDate, "D:20261122203000+00'00'", 'PDF metadata should reuse the saved report creation time');
assert.equal(pdfMetadata.fileId, '30000000000040008000000000000001', 'PDF ID should derive deterministically from the saved report ID');
assert.deepEqual(embeddedFiles, [{ filename: 'ZamArabicSans-Regular.ttf', base64: fontBase64 }], 'the unified Arabic/Latin TTF should be embedded once');
assert.deepEqual(registeredFonts, [{ filename: 'ZamArabicSans-Regular.ttf', fontName: 'ZamArabicSans', style: 'normal' }]);
assert.ok(measured.length > 5, 'text width should be measured for line wrapping');
assert.ok(measured.some(text => text.includes('محمود شريف')), 'supervisor should be measured as the original logical Arabic text');
assert.ok(drawn.some(item => item.text === 'المشرف: محمود شريف' && item.y < 96), 'supervisor name should appear in the report header');
assert.ok(!drawn.some(item => ['الفرع', 'الوردية', 'التاريخ'].includes(item.text)), 'crossed metadata cards should be removed');
assert.ok(drawn.some(item => item.text.includes('زام الرئيسي') && item.y < 96), 'branch context in the header should remain');
assert.ok(drawn.some(item => item.text.includes('2026-11-22') && item.y < 96), 'date context in the header should remain');
assert.ok(drawn.length > 10 && drawn.every(item => ['right', 'center'].includes(item.options.align)), 'report text should use the right-aligned layout, with centered waste quantities');
const contentWidth = 595.28 - 42 * 2;
assert.ok(boxes.filter(box => Math.abs(box.width - contentWidth) < 0.01).length >= 5,
  'shift issues, technical issues, and Google comments should use organized full-width cards');
const outputText = drawn.map(item => item.text).join(' ');
for (const expected of ['تقرير مشرف الوردية', 'محمود شريف', 'زام الرئيسي', 'إجمالي المبيعات', 'عدد الفواتير / الطلبات', '15', 'قهوة', 'تأخر صيانة الثلاجة', 'الحل / الإجراء المتخذ: تم فتح بلاغ', 'الحل / الإجراء المتخذ: —', 'الحل / إجراء المعالجة: تم التواصل مع العميل', 'MARKER_AFTER_900', 'MARKER_AFTER_12000', 'App A', 'مشاكل الوردية', 'المشاكل التقنية', 'الشكاوى وتعليقات خرائط Google', 'تعليق خرائط Google', 'تعليق Google Maps إيجابي ضمن التقرير', 'عطل الشاشة']) {
  assert.ok(outputText.includes(expected), `PDF should include ${expected}`);
}
assert.ok(!outputText.includes('INTERNAL_COMMENT_SECRET_MARKER'), 'PDF must never expose a technical-issue internal comment');
assert.ok(!outputText.includes('بلاغ تاريخي يجب استبعاده'), 'the PDF must exclude unlinked historical technical issues');
assert.ok(!outputText.includes('بلاغ تقرير آخر يجب استبعاده'), 'the PDF must exclude issues linked to another report');
const payload = buildReportEmailPayload({
  from: 'ZAM Reports <reports@example.test>',
  report: { report_date: '2026-11-22', shift_type: 'Evening' },
  branchName: 'زام الرئيسي',
  recipients: ['manager@example.test', 'supervisor@example.test', 'operations@zam.sa', 'manager@example.test'],
  html: '<p>Local test only</p>',
  pdfFilename: 'zam-shift-report-test.pdf',
  pdfBytes,
});
assert.equal(payload.to, 'operations@zam.sa', 'the shared To field must not disclose individual recipients');
assert.deepEqual(payload.bcc, ['manager@example.test', 'supervisor@example.test'], 'authorized recipients should receive unique private copies');
assert.ok(!payload.bcc.includes('operations@zam.sa'), 'the operations mailbox must not be duplicated in BCC');
assert.deepEqual(Buffer.from(payload.attachments[0].content, 'base64'), Buffer.from(pdfBytes), 'the email attachment must contain the exact bytes returned by the PDF builder');
assert.throws(() => buildReportEmailPayload({
  from: 'Operations <onboarding@resend.dev>',
  report: { report_date: '2026-11-22' },
  branchName: 'زام الرئيسي',
  recipients: ['manager@example.test'],
  pdfFilename: 'invalid.pdf',
  pdfBytes,
}), /report_sender_not_configured/);

const reportDate = '2026-11-25';
const weekday = new Date(`${reportDate}T00:00:00.000Z`).getUTCDay();
const branchId = 'branch-a';
const branchHours = { opening_time: '05:30', closing_time: '02:30' };
const eveningWindow = buildShiftWindow(reportDate, 'Evening', branchHours);
assert.equal(eveningWindow.startAt.toISOString(), '2026-11-25T12:30:00.000Z', 'evening starts at 15:30 Riyadh time');
assert.equal(eveningWindow.endAt.toISOString(), '2026-11-25T23:30:00.000Z', 'evening closes at 02:30 Riyadh time the next day');
const checklistSummary = buildChecklistSummary({
  branchId,
  branchName: 'زام الرئيسي',
  reportDate,
  shiftType: 'Evening',
  branchHours,
  templates: [
    { id: 'daily', branch_id: branchId, shift_type: 'Evening', frequency: 'daily', task_type: 'standard', is_active: true },
    { id: 'weekly-due', branch_id: branchId, shift_type: 'Evening', frequency: 'weekly', days_of_week: [weekday], task_type: 'standard', is_active: true },
    { id: 'weekly-not-due', branch_id: branchId, shift_type: 'Evening', frequency: 'weekly', days_of_week: [(weekday + 1) % 7], task_type: 'standard', is_active: true },
    { id: 'hourly', branch_id: branchId, shift_type: 'Evening', frequency: 'hourly', task_type: 'restroom_check', is_active: true },
    { id: 'inventory', branch_id: branchId, shift_type: 'Evening', frequency: 'daily', task_type: 'inventory_count', is_active: true },
    { id: 'linked-global', branch_id: null, checklist_template_branches: [{ branch_id: branchId }], shift_type: 'Both', frequency: 'daily', task_type: 'standard', is_active: true },
    { id: 'unlinked-global', branch_id: null, shift_type: 'Both', frequency: 'daily', task_type: 'standard', is_active: true },
  ],
  logs: [
    { template_id: 'daily', branch_id: branchId, status: 'Completed', execution_date: reportDate, shift_type: 'Evening', created_at: '2026-11-25T13:00:00.000Z' },
    { template_id: 'linked-global', branch_id: branchId, status: 'done', execution_date: reportDate, shift_type: 'Evening', created_at: '2026-11-25T14:00:00.000Z' },
    { template_id: 'daily', branch_id: 'branch-b', status: 'Completed', execution_date: reportDate, shift_type: 'Evening', created_at: '2026-11-25T15:00:00.000Z' },
    { template_id: 'unlinked-global', branch_id: branchId, status: 'Completed', execution_date: reportDate, shift_type: null, created_at: '2026-11-25T16:00:00.000Z' },
  ],
  hourlyLogs: [
    { template_id: 'hourly', branch_id: branchId, status: 'Completed', execution_date: reportDate, shift_type: 'Evening', created_at: '2026-11-25T22:00:00.000Z' },
    { template_id: 'hourly', branch_id: branchId, status: 'NotPerformed', execution_date: '2026-11-26', shift_type: 'Evening', created_at: '2026-11-26T00:29:59.000Z' },
    { template_id: 'hourly', branch_id: branchId, status: 'Completed', execution_date: '2026-11-26', shift_type: 'Evening', created_at: '2026-11-26T00:30:00.000Z' },
    { template_id: 'hourly', branch_id: 'branch-b', status: 'Completed', execution_date: reportDate, shift_type: 'Evening', created_at: '2026-11-25T22:00:00.000Z' },
  ],
});
assert.deepEqual(checklistSummary, {
  nonHourly: { scheduled: 4, completed: 2, incomplete: 2 },
  hourly: { completed: 1, notPerformed: 1 },
}, 'checklist counts must respect recurrence, branch, shift, and the one-hour reporting grace');

const pdfSource = readFileSync(new URL('../supabase/functions/send-report-copy/report-pdf.mjs', import.meta.url), 'utf8');
assert.match(pdfSource, /const lineHeight = size \* 1\.7;/, 'PDF paragraph lines must have readable vertical spacing');
assert.match(pdfSource, /function addSection\(title\) \{\s*ensureSpace\(72\);\s*y \+= 32;/,
  'section headings must retain the adjusted spacing');
console.log('send-report-copy PDF builder tests: passed (jsPDF mocks; no email sent)');
