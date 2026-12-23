import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDailyReportPdf } from '../supabase/functions/send-report-copy/report-pdf.mjs';
import { buildReportEmailPayload } from '../supabase/functions/send-report-copy/report-email-payload.mjs';
import { buildChecklistSummary, buildShiftWindow } from '../supabase/functions/send-report-copy/checklist-summary.mjs';

const drawn = [];
const pages = [];
const boxes = [];
const gridRects = [];
const gridLines = [];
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
  rect(x, y, width, height, style) { gridRects.push({ x, y, width, height, style, page: this.page.number }); }
  roundedRect(x, y, width, height, rx, ry, style) {
    boxes.push({ x, y, width, height, rx, ry, style, page: this.page.number });
  }
  addPage() { this.page = this.makePage(); pages.push(this.page); }
  getTextWidth(text) { measured.push(String(text)); return [...String(text)].length * fontState.size * 0.52; }
  text(text, x, y, options) { drawn.push({ text, x, y, options, page: this.page.number }); }
  setDrawColor() {}
  setLineWidth() {}
  line(x1, y1, x2, y2) { gridLines.push({ x1, y1, x2, y2, page: this.page.number }); }
  lines() {}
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
    branch_id: 'branch-a',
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
    { id: 'issue-other-branch', report_id: null, branch_id: 'branch-b', title: 'بلاغ فرع آخر يجب استبعاده', description: 'فرع مختلف', status: 'open' },
    { id: 'issue-resolved-unlinked', report_id: null, branch_id: 'branch-a', title: 'بلاغ محلول غير مرتبط يجب استبعاده', description: 'محلول', status: 'resolved' },
    { id: 'issue-open-branch', report_id: null, branch_id: 'branch-a', title: 'بلاغ مفتوح في الفرع', description: 'غير مرتبط بالتقرير لكنه مفتوح', source: 'fridge', priority: 'high', status: 'open', created_at: '2026-11-22T10:00:00.000Z', internal_comment: 'الاتصال بالفني بعد يومين' },
  ],
  complaintFollowUps: [
    { comment_text: 'شكوى سابقة ما زالت مفتوحة', status: 'معلقة', owner: 'مشرف الشفت', action_taken: 'متابعة مع الفرع', daily_reports: { branch_id: 'branch-a', report_date: '2026-11-20', shift_type: 'Morning' } },
  ],
});

assert.equal(Buffer.from(pdfBytes).subarray(0, 5).toString('ascii'), '%PDF-', 'builder should return serialized PDF bytes');
assert.ok(pages.length > 1, 'long report details should paginate');
assert.equal(pdfMetadata.creationDate, "D:20261122203000+00'00'", 'PDF metadata should reuse the saved report creation time');
assert.equal(pdfMetadata.fileId, '30000000000040008000000000000001', 'PDF ID should derive deterministically from the saved report ID');
assert.deepEqual(embeddedFiles, [{ filename: 'ZamArabicSans-Regular.ttf', base64: fontBase64 }], 'the unified Arabic/Latin TTF should be embedded once');
assert.deepEqual(registeredFonts, [{ filename: 'ZamArabicSans-Regular.ttf', fontName: 'ZamArabicSans', style: 'normal' }]);
assert.ok(measured.length > 5, 'text width should be measured for line wrapping');
assert.ok(drawn.some(item => item.text.includes('محمود شريف')), 'supervisor should render as the original logical Arabic text');
assert.ok(drawn.some(item => item.text.includes('المشرف: محمود شريف') && item.y < 116), 'supervisor name should appear in the report header');
assert.ok(!drawn.some(item => ['الفرع', 'الوردية', 'التاريخ'].includes(item.text)), 'crossed metadata cards should be removed');
assert.ok(drawn.some(item => item.text.includes('زام الرئيسي') && item.y < 116), 'branch context in the header should remain');
assert.ok(drawn.some(item => item.text.includes('2026-11-22') && item.y < 116), 'date context in the header should remain');
assert.ok(drawn.length > 10 && drawn.every(item => ['right', 'center'].includes(item.options.align)), 'report text should use the right-aligned layout, with centered waste quantities');
const contentWidth = 595.28 - 42 * 2;
assert.ok(gridRects.filter(rect => Math.abs(rect.width - contentWidth) < 0.01).length >= 10,
  'every report card should render as a full-width grid table');
assert.ok(gridLines.some(line => line.x1 === line.x2 && line.y2 > line.y1),
  'tables should draw vertical column rules, not text inside cards');
assert.ok(boxes.some(box => Math.abs(box.width - contentWidth) < 0.01 && box.rx >= 8 && box.style === 'S'),
  'tables should have curved outer corners, not sharp ones');
const outputText = drawn.map(item => item.text).join(' ');
const compactText = outputText.replace(/\s+/g, '');
for (const expected of ['تقرير مشرف الوردية', 'محمود شريف', 'زام الرئيسي', 'إجمالي المبيعات', 'عدد الفواتير / الطلبات', '15', 'قهوة', 'الصنف', 'الكمية', 'السبب والتفصيل', 'مهام الفرع بالكامل', 'مهام تنظيف المرافق', '42', 'تأخر صيانة الثلاجة', 'الإجراء المتخذ', 'تم فتح بلاغ', 'تم التواصل مع العميل', 'MARKER_AFTER_900', 'MARKER_AFTER_12000', 'App A', 'مشاكل الوردية', 'نوع المشكلة', 'المشاكل التقنية', 'تعليق المتابعة', 'بلاغ مفتوح في الفرع', 'الاتصال بالفني بعد يومين', 'تقييمات وشكاوى Google Maps', 'النوع', 'التعليق', 'المسؤول', 'تعليق Google Maps إيجابي ضمن التقرير', 'عطل الشاشة', 'متابعة شكاوى العملاء وحالة المعالجة', 'شكوى سابقة ما زالت مفتوحة']) {
  assert.ok(outputText.includes(expected) || compactText.includes(expected.replace(/\s+/g, '')), `PDF should include ${expected}`);
}
assert.ok(!outputText.includes('بلاغ فرع آخر يجب استبعاده'), 'the PDF must exclude open issues from another branch');
assert.ok(!outputText.includes('بلاغ محلول غير مرتبط يجب استبعاده'), 'the PDF must exclude resolved unlinked issues');
assert.ok(compactText.includes('INTERNAL_COMMENT_SECRET_MARKER'), 'the follow-up comment column should show the technical follow-up note to the report recipients');
const indexSource = readFileSync(new URL('../supabase/functions/send-report-copy/index.ts', import.meta.url), 'utf8');
assert.match(indexSource, /report_id\.eq\.\$\{reportId\},and\(branch_id\.eq\.\$\{branchId\},status\.eq\.open\)/,
  'technical issues must be scoped to this report plus open issues in its branch');
assert.match(indexSource, /daily_reports!inner\(branch_id,report_date,shift_type\)/,
  'complaint follow-ups must be scoped to the report branch');
assert.match(indexSource, /المهام المنفذة في الوردية/, 'the email body itself must show executed tasks');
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
  totalCompleted: 3,
}, 'checklist counts must respect recurrence, branch, shift, and the one-hour reporting grace');

// A morning task recorded late (after the 16:30 grace end) for the same
// business date still counts, matching the branch checklist dashboard.
const lateSummary = buildChecklistSummary({
  branchId, branchName: 'زام الرئيسي', reportDate, shiftType: 'Morning', branchHours,
  templates: [
    { id: 'morning-task', branch_id: branchId, shift_type: 'Morning', frequency: 'daily', task_type: 'standard', is_active: true },
  ],
  logs: [
    { template_id: 'morning-task', branch_id: branchId, status: 'Completed', execution_date: reportDate, shift_type: 'Morning', created_at: '2026-11-25T16:00:00.000Z' },
  ],
  hourlyLogs: [],
});
assert.equal(lateSummary.nonHourly.completed, 1, 'late-recorded morning tasks must count as executed');
assert.equal(lateSummary.totalCompleted, 1);

const pdfSource = readFileSync(new URL('../supabase/functions/send-report-copy/report-pdf.mjs', import.meta.url), 'utf8');
assert.match(pdfSource, /const lineHeight = size \* 1\.7;/, 'PDF paragraph lines must have readable vertical spacing');
assert.match(pdfSource, /function addSection\(title\) \{\s*ensureSpace\(96\);\s*y \+= 26;/,
  'section headings must retain the adjusted spacing');
console.log('send-report-copy PDF builder tests: passed (jsPDF mocks; no email sent)');
