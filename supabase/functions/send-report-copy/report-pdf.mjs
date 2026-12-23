const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 42;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const HEADER_HEIGHT = 116;
const FOOTER_RESERVE = 54;
const FONT_FILE = 'ZamArabicSans-Regular.ttf';
const FONT_NAME = 'ZamArabicSans';
const COLORS = {
  ink: [0.12, 0.15, 0.13],
  muted: [0.38, 0.42, 0.39],
  green: [0.08, 0.32, 0.23],
  greenLight: [0.93, 0.96, 0.94],
  greenBorder: [0.82, 0.88, 0.84],
  rule: [0.84, 0.87, 0.85],
  white: [1, 1, 1],
};

function cleanText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function amount(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return cleanText(value) || '—';
  return number.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function stableCreationDate(value) {
  const date = new Date(value ?? '');
  const year = date.getUTCFullYear();
  if (!Number.isFinite(date.getTime()) || year < 1970 || year > 2037) return "D:20000101000000+00'00'";
  return `D:${date.toISOString().slice(0, 19).replace(/[-:T]/g, '')}+00'00'`;
}

function shiftLabel(value) {
  if (value === 'Morning') return 'صباحية';
  if (value === 'Evening') return 'مسائية';
  return cleanText(value) || '—';
}

/** @param {import('./report-types.ts').BuildDailyReportPdfInput} input */
export async function buildDailyReportPdf({
  jsPDF,
  fontBase64,
  logoDataUri,
  report,
  branchName,
  checklistSummary = null,
  waste = [],
  issues = [],
  reviews = [],
  technicalIssues = [],
  complaintFollowUps = [],
}) {
  const reportId = report?.id == null ? null : String(report.id);
  // The caller scopes technical issues to this report plus the branch's open
  // issues (the same card the supervisor sees on the report page); dedupe here.
  const linkedTechnicalIssues = [...new Map(
    (Array.isArray(technicalIssues) ? technicalIssues : [])
      .filter((row) => (reportId && String(row?.report_id) === reportId)
        || (row?.status === 'open' && report?.branch_id
          && String(row?.branch_id) === String(report.branch_id)))
      .map((row, index) => [String(row?.id ?? `row-${index}`), row]),
  ).values()];
  const doc = new jsPDF({
    unit: 'pt',
    format: [PAGE_WIDTH, PAGE_HEIGHT],
    compress: true,
    putOnlyUsedFonts: true,
  });
  const fileId = reportId?.replace(/-/g, '');
  doc.setCreationDate(stableCreationDate(report?.created_at));
  doc.setFileId(/^[a-f0-9]{32}$/i.test(fileId || '') ? fileId : '00000000000000000000000000000000');
  doc.addFileToVFS(FONT_FILE, fontBase64);
  doc.addFont(FONT_FILE, FONT_NAME, 'normal');
  doc.setFont(FONT_NAME, 'normal');

  let y = HEADER_HEIGHT + 22;

  function setTextStyle(size, color = COLORS.ink) {
    doc.setFont(FONT_NAME, 'normal');
    doc.setFontSize(size);
    doc.setTextColor(...color.map((channel) => Math.round(channel * 255)));
  }

  function measure(text, size) {
    doc.setFont(FONT_NAME, 'normal');
    doc.setFontSize(size);
    return doc.getTextWidth(text);
  }

  function drawAt(text, x, baseline, size, color = COLORS.ink, align = 'right') {
    setTextStyle(size, color);
    doc.text(String(text), x, baseline, { align });
  }

  function roundedBox(x, top, width, height, fill, border = COLORS.greenBorder, radius = 8) {
    doc.setFillColor(...fill.map((channel) => Math.round(channel * 255)));
    doc.setDrawColor(...border.map((channel) => Math.round(channel * 255)));
    if (typeof doc.roundedRect === 'function') doc.roundedRect(x, top, width, height, radius, radius, 'FD');
    else doc.rect(x, top, width, height, 'FD');
  }

  function drawPageHeader() {
    doc.setFillColor(...COLORS.green.map((channel) => Math.round(channel * 255)));
    doc.rect(0, 0, PAGE_WIDTH, HEADER_HEIGHT, 'F');
    // Thin gold accent along the bottom edge of the header.
    doc.setFillColor(194, 158, 82);
    doc.rect(0, HEADER_HEIGHT - 3, PAGE_WIDTH, 3, 'F');
    if (logoDataUri && typeof doc.addImage === 'function') {
      try {
        if (typeof doc.getImageProperties === 'function') doc.getImageProperties(logoDataUri);
        roundedBox(MARGIN, 23, 52, 70, COLORS.white, COLORS.white, 10);
        doc.addImage(logoDataUri, 'PNG', MARGIN + 4, 26, 44, 64, undefined, 'FAST');
      } catch {
        // The logo is optional; a bad image must not prevent the report PDF from being sent.
      }
    }
    const textRight = PAGE_WIDTH - MARGIN;
    const textWidth = CONTENT_WIDTH - 76;
    drawAt('ZAM Coffee Operations', textRight, 30, 9, [0.75, 0.86, 0.79]);
    drawAt('تقرير مشرف الوردية', textRight, 62, 23, COLORS.white);
    // Short accent rule under the title, aligned to the text edge.
    doc.setFillColor(194, 158, 82);
    doc.rect(textRight - 56, 72, 56, 2.5, 'F');
    const meta = `${cleanText(branchName) || 'الفرع'} · ${cleanText(report.report_date) || '—'} · وردية ${shiftLabel(report.shift_type)}`;
    wrapText(meta, 9.5, textWidth).slice(0, 1)
      .forEach((line) => drawAt(line, textRight, 90, 9.5, [0.88, 0.94, 0.9]));
    drawAt(`المشرف: ${cleanText(report.supervisor_name) || '—'}`, textRight, 106, 9.5, [0.88, 0.94, 0.9]);
  }

  function addPage() {
    doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    drawPageHeader();
    y = HEADER_HEIGHT + 22;
  }

  function ensureSpace(height) {
    if (y + height > PAGE_HEIGHT - FOOTER_RESERVE) addPage();
  }

  function splitLongWord(word, size, maxWidth) {
    const lines = [];
    let chunk = '';
    for (const char of word) {
      const next = chunk + char;
      if (chunk && measure(next, size) > maxWidth) {
        lines.push(chunk);
        chunk = char;
      } else chunk = next;
    }
    if (chunk) lines.push(chunk);
    return lines;
  }

  function wrapText(value, size, maxWidth) {
    const text = cleanText(value) || '—';
    const lines = [];
    let current = '';
    for (const word of text.split(' ')) {
      const candidate = current ? `${current} ${word}` : word;
      if (measure(candidate, size) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) lines.push(current);
      current = '';
      if (measure(word, size) <= maxWidth) current = word;
      else {
        const pieces = splitLongWord(word, size, maxWidth);
        lines.push(...pieces.slice(0, -1));
        current = pieces.at(-1) || '';
      }
    }
    if (current) lines.push(current);
    return lines.length ? lines : ['—'];
  }

  function addWrapped(value, { size = 9.5, color = COLORS.ink, maxWidth = CONTENT_WIDTH, indent = 0 } = {}) {
    const lines = wrapText(value, size, maxWidth);
    const lineHeight = size * 1.7;
    for (const line of lines) {
      ensureSpace(lineHeight + 2);
      y += lineHeight;
      drawAt(line, PAGE_WIDTH - MARGIN - indent, y, size, color);
    }
    return lines.length;
  }

  function addSection(title) {
    ensureSpace(96);
    y += 26;
    drawAt(title, PAGE_WIDTH - MARGIN, y, 12, COLORS.green);
    y += 9;
    doc.setDrawColor(...COLORS.rule.map((channel) => Math.round(channel * 255)));
    doc.setLineWidth(0.7);
    doc.line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
    y += 14;
  }

  function drawSalesCards() {
    const gap = 8;
    const width = (CONTENT_WIDTH - gap) / 2;
    const height = 61;
    const rightX = MARGIN + (width + gap) * 2;
    const middleX = MARGIN + width + gap;
    const top = y;
    const cards = [
      {
        x: MARGIN + width + gap,
        title: 'مهام الفرع بالكامل',
        primary: `${amount(checklistSummary.nonHourly.completed)} من ${amount(checklistSummary.nonHourly.scheduled)} منفذة`,
        secondary: `غير منفذة: ${amount(checklistSummary.nonHourly.incomplete)}`,
      },
      {
        x: MARGIN,
        title: 'مهام تنظيف المرافق',
        primary: `منفذة: ${amount(checklistSummary.hourly.completed)}`,
        secondary: `غير منفذة: ${amount(checklistSummary.hourly.notPerformed)}`,
      },
    ];
    for (const card of cards) {
      roundedBox(card.x, top, width, height, COLORS.greenLight, COLORS.greenBorder, 8);
      drawAt(card.label, card.x + width - 12, top + 20, 8, COLORS.muted);
      drawAt(card.value, card.x + width - 12, top + 45, 15, COLORS.green);
    }
    y = top + height + 7;
  }

  function formatReportDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    return match ? `${match[3]}-${match[2]}-${match[1]}` : cleanText(value) || '—';
  }

  function formatDateTime(value) {
    const date = new Date(value || '');
    if (!Number.isFinite(date.getTime())) return cleanText(value) || '—';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Riyadh', day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const part = (type) => parts.find((item) => item.type === type)?.value || '';
    return `${part('day')}-${part('month')}-${part('year')} ${part('hour')}:${part('minute')}`;
  }

  function priorityLabel(value) {
    const priority = cleanText(value);
    return { high: 'عالية', normal: 'عادية', low: 'منخفضة' }[priority.toLowerCase()] || priority || '—';
  }

  function technicalStatusLabel(value) {
    const status = cleanText(value);
    return status === 'resolved' ? 'تم الحل' : status === 'open' ? 'مفتوح' : status || '—';
  }

  // One grid table for every report card, mirroring the tables on the shift
  // report page: dark header, vertical + horizontal rules, wrapped cells,
  // and a repeated header when a table crosses a page.
  function drawTable(columns, rows, emptyMessage) {
    if (!rows.length) {
      addWrapped(emptyMessage, { color: COLORS.muted });
      return;
    }
    const totalWeight = columns.reduce((sum, column) => sum + column.weight, 0);
    const widths = columns.map((column) => CONTENT_WIDTH * column.weight / totalWeight);
    const rightEdges = [];
    let edge = PAGE_WIDTH - MARGIN;
    for (const width of widths) { rightEdges.push(edge); edge -= width; }
    const fontSize = 8.2;
    const lineHeight = 11.5;
    const cellPaddingX = 7;
    const cellPaddingY = 6;
    const cornerRadius = 9;
    let segmentTop = null;
    let lastHeaderHeight = 0;

    // Round the outer corners of one table segment (one page's worth):
    // mask the sharp corner triangles with the page colour, then stroke a
    // rounded outline over the grid.
    function finishSegment() {
      if (segmentTop === null || y <= segmentTop) return;
      const top = segmentTop;
      const bottom = y;
      const left = MARGIN;
      const right = PAGE_WIDTH - MARGIN;
      const r = cornerRadius;
      if (typeof doc.lines === 'function') {
        doc.setFillColor(255, 255, 255);
        const arc = (cx, cy, from, to) => {
          const points = [];
          for (let step = 0; step <= 6; step += 1) {
            const angle = from + (to - from) * step / 6;
            points.push([cx + (r - 0.3) * Math.cos(angle), cy + (r - 0.3) * Math.sin(angle)]);
          }
          return points;
        };
        const mask = (corner, arcPoints) => {
          const polygon = [corner, ...arcPoints];
          const segments = polygon.slice(1).map((point, index) =>
            [point[0] - polygon[index][0], point[1] - polygon[index][1]]);
          doc.lines(segments, polygon[0][0], polygon[0][1], [1, 1], 'F', true);
        };
        mask([right + 1.5, top - 1.5], arc(right - r, top + r, -Math.PI / 2, 0));
        mask([left - 1.5, top - 1.5], arc(left + r, top + r, Math.PI, Math.PI * 1.5));
        mask([right + 1.5, bottom + 1.5], arc(right - r, bottom - r, 0, Math.PI / 2));
        mask([left - 1.5, bottom + 1.5], arc(left + r, bottom - r, Math.PI / 2, Math.PI));
      }
      doc.setDrawColor(...COLORS.greenBorder.map((channel) => Math.round(channel * 255)));
      doc.setLineWidth(0.8);
      if (typeof doc.roundedRect === 'function') {
        doc.roundedRect(left, top, CONTENT_WIDTH, bottom - top, r, r, 'S');
      } else {
        doc.rect(left, top, CONTENT_WIDTH, bottom - top, 'S');
      }
      segmentTop = null;
    }

    function drawHeader() {
      const titleLines = columns.map((column, index) =>
        wrapText(column.title, 8, widths[index] - cellPaddingX * 2));
      const headerHeight = Math.max(...titleLines.map((lines) => lines.length)) * lineHeight + cellPaddingY * 2;
      lastHeaderHeight = headerHeight;
      ensureSpace(headerHeight + lineHeight + cellPaddingY * 2);
      const top = y;
      segmentTop = top;
      doc.setFillColor(...COLORS.green.map((channel) => Math.round(channel * 255)));
      doc.rect(MARGIN, top, CONTENT_WIDTH, headerHeight, 'F');
      titleLines.forEach((lines, index) => {
        lines.forEach((line, lineIndex) => {
          const align = columns[index].align || 'right';
          const x = align === 'center'
            ? rightEdges[index] - widths[index] / 2
            : rightEdges[index] - cellPaddingX;
          drawAt(line, x, top + cellPaddingY + 8 + lineIndex * lineHeight, 8, COLORS.white, align);
        });
      });
      drawGrid(top, headerHeight);
      y = top + headerHeight;
    }

    function drawGrid(top, height) {
      doc.setDrawColor(...COLORS.greenBorder.map((channel) => Math.round(channel * 255)));
      doc.setLineWidth(0.6);
      doc.rect(MARGIN, top, CONTENT_WIDTH, height, 'S');
      for (let index = 0; index < columns.length - 1; index += 1) {
        const x = rightEdges[index] - widths[index];
        doc.line(x, top, x, top + height);
      }
    }

    drawHeader();
    rows.forEach((row, rowIndex) => {
      const cellLines = columns.map((column, index) =>
        wrapText(row[index] ?? '—', fontSize, widths[index] - cellPaddingX * 2));
      const lineCount = Math.max(...cellLines.map((lines) => lines.length));
      const fullRowHeight = lineCount * lineHeight + cellPaddingY * 2;
      const freshPageRowSpace = PAGE_HEIGHT - FOOTER_RESERVE - (HEADER_HEIGHT + 22) - lastHeaderHeight;
      if (fullRowHeight > PAGE_HEIGHT - FOOTER_RESERVE - y && fullRowHeight <= freshPageRowSpace) {
        finishSegment();
        addPage();
        drawHeader();
      }
      let offset = 0;
      while (offset < lineCount) {
        const available = Math.floor(
          (PAGE_HEIGHT - FOOTER_RESERVE - y - cellPaddingY * 2) / lineHeight);
        if (available < 1) {
          finishSegment();
          addPage();
          drawHeader();
          continue;
        }
        const take = Math.min(lineCount - offset, available);
        const rowHeight = take * lineHeight + cellPaddingY * 2;
        const top = y;
        if (rowIndex % 2 === 1) {
          doc.setFillColor(...COLORS.greenLight.map((channel) => Math.round(channel * 255)));
          doc.rect(MARGIN, top, CONTENT_WIDTH, rowHeight, 'F');
        }
        cellLines.forEach((lines, index) => {
          lines.slice(offset, offset + take).forEach((line, lineIndex) => {
            const align = columns[index].align || 'right';
            const x = align === 'center'
              ? rightEdges[index] - widths[index] / 2
              : rightEdges[index] - cellPaddingX;
            drawAt(line, x, top + cellPaddingY + 8 + lineIndex * lineHeight, fontSize, COLORS.ink, align);
          });
        });
        drawGrid(top, rowHeight);
        y = top + rowHeight;
        offset += take;
        if (offset < lineCount) {
          finishSegment();
          addPage();
          drawHeader();
        }
      }
    });
    finishSegment();
    y += 6;
  }

  function drawWasteTable(rows) {
    drawTable(
      [
        { title: 'الصنف', weight: 1.6 },
        { title: 'الكمية', weight: 0.9, align: 'center' },
        { title: 'السبب والتفصيل', weight: 3 },
      ],
      rows.map((row) => [
        cleanText(row.item_name) || '—',
        `${row.quantity ?? '—'} ${cleanText(row.unit)}`.trim(),
        [row.reason, row.root_cause, row.corrective_action].map(cleanText).filter(Boolean).join(' · ') || '—',
      ]),
      'لا توجد سجلات هدر لهذا التقرير.',
    );
  }

  function drawChecklistCards() {
    if (!checklistSummary) {
      addWrapped('لا يتوفر ملخص مطابق لبيانات الفرع والوردية.', { color: COLORS.muted });
      return;
    }
    const totalCompleted = checklistSummary.totalCompleted
      ?? (checklistSummary.nonHourly.completed + checklistSummary.hourly.completed);
    const gap = 8;
    const width = (CONTENT_WIDTH - gap) / 2;
    const height = 73;
    const top = y;
    const cards = [
      {
        x: MARGIN + (width + gap) * 2,
        title: 'إجمالي المهام المنفذة في الوردية',
        primary: amount(totalCompleted),
        secondary: `غير منفذة: ${amount(checklistSummary.nonHourly.incomplete + checklistSummary.hourly.notPerformed)}`,
      },
      {
        x: MARGIN + width + gap,
        title: 'المهام غير الساعية',
        primary: `${amount(checklistSummary.nonHourly.completed)} من ${amount(checklistSummary.nonHourly.scheduled)} منفذة`,
        secondary: `غير منفذة: ${amount(checklistSummary.nonHourly.incomplete)}`,
      },
      {
        x: MARGIN,
        title: 'المهام الساعية المسجلة',
        primary: `منفذة: ${amount(checklistSummary.hourly.completed)}`,
        secondary: `غير منفذة: ${amount(checklistSummary.hourly.notPerformed)}`,
      },
    ];
    for (const card of cards) {
      roundedBox(card.x, top, width, height, COLORS.greenLight, COLORS.greenBorder, 8);
      wrapText(card.title, 8, width - 22).slice(0, 2)
        .forEach((line, index) => drawAt(line, card.x + width - 11, top + 16 + index * 10, 8, COLORS.muted));
      drawAt(card.primary, card.x + width - 11, top + 48, 12, COLORS.green);
      drawAt(card.secondary, card.x + width - 11, top + 64, 8.5, COLORS.ink);
    }
    y = top + height + 5;
  }

  function drawShiftIssues() {
    const rows = Array.isArray(issues) ? issues : [];
    drawTable(
      [
        { title: 'نوع المشكلة', weight: 1.1 },
        { title: 'المشكلة', weight: 2.6 },
        { title: 'الإجراء المتخذ', weight: 2.2 },
        { title: 'الأولوية', weight: 0.9 },
      ],
      rows.map((row) => [
        cleanText(row.issue_type) || 'مشكلة في الوردية',
        cleanText(row.description) || '—',
        cleanText(row.action_taken) || '—',
        priorityLabel(row.priority),
      ]),
      'لا توجد مشاكل وردية مسجلة لهذا التقرير.',
    );
  }

  function drawTechnicalIssues() {
    addWrapped('تشمل البلاغات المفتوحة في الفرع والمرتبطة بهذا التقرير.', { size: 8.5, color: COLORS.muted });
    y += 8;
    drawTable(
      [
        { title: 'العنوان', weight: 1.6 },
        { title: 'الوصف الأصلي', weight: 2.2 },
        { title: 'الأولوية', weight: 0.8 },
        { title: 'الحالة', weight: 0.8 },
        { title: 'تعليق المتابعة', weight: 1.8 },
        { title: 'تاريخ التسجيل', weight: 1 },
      ],
      linkedTechnicalIssues.map((row) => [
        cleanText(row.title) || 'مشكلة تقنية',
        cleanText(row.description) || '—',
        priorityLabel(row.priority),
        technicalStatusLabel(row.status),
        cleanText(row.internal_comment) || '—',
        formatDateTime(row.created_at),
      ]),
      'لا توجد مشاكل تقنية مفتوحة في الفرع أو مرتبطة بهذا التقرير.',
    );
  }

  function drawGoogleReviews() {
    const rows = Array.isArray(reviews) ? reviews : [];
    addSection('تقييمات وشكاوى Google Maps');
    drawTable(
      [
        { title: 'النوع', weight: 1.1 },
        { title: 'التعليق', weight: 3.2 },
        { title: 'الحالة', weight: 1 },
        { title: 'المسؤول', weight: 1 },
        { title: 'الإجراء', weight: 1.8 },
      ],
      rows.map((row) => {
        const type = cleanText(row.review_type);
        return [
          type === 'positive' ? 'إيجابي' : type === 'negative' || !type ? 'سلبي' : type,
          cleanText(row.comment_text) || '—',
          cleanText(row.status) || '—',
          cleanText(row.owner) || '—',
          cleanText(row.action_taken) || '—',
        ];
      }),
      'لا توجد تقييمات أو شكاوى Google Maps مسجلة لهذا التقرير.',
    );
  }

  function drawComplaintFollowUps() {
    addSection('متابعة شكاوى العملاء وحالة المعالجة');
    if (!Array.isArray(complaintFollowUps)) {
      addWrapped('تعذّر تحميل متابعة شكاوى العملاء لهذا التقرير.', { color: COLORS.muted });
      return;
    }
    addWrapped('الشكاوى المفتوحة في الفرع حتى وقت إرسال التقرير.', { size: 8.5, color: COLORS.muted });
    y += 8;
    drawTable(
      [
        { title: 'التاريخ والوردية', weight: 1.2 },
        { title: 'تعليق العميل', weight: 2.6 },
        { title: 'الحالة', weight: 0.9 },
        { title: 'المسؤول', weight: 1 },
        { title: 'الإجراء / آخر ملاحظة', weight: 1.8 },
      ],
      complaintFollowUps.map((row) => {
        const source = row.daily_reports || {};
        const date = formatReportDate(source.report_date || row.created_at);
        const shift = source.shift_type ? ` · ${shiftLabel(source.shift_type)}` : '';
        return [
          `${date}${shift}`,
          cleanText(row.comment_text) || '—',
          cleanText(row.status) || 'معلقة',
          cleanText(row.owner) || '—',
          cleanText(row.action_taken) || '—',
        ];
      }),
      'لا توجد شكاوى عملاء مفتوحة في الفرع.',
    );
  }

  drawPageHeader();
  addSection('المبيعات وعدد الفواتير');
  drawSalesCards();
  addSection('ملخص الهدر');
  drawWasteTable(Array.isArray(waste) ? waste : []);
  addSection('ملخص التشيك ليست');
  drawChecklistCards();
  addSection('مشاكل الوردية');
  drawShiftIssues();
  addSection('المشاكل التقنية');
  drawTechnicalIssues();
  drawGoogleReviews();
  drawComplaintFollowUps();

  const pageCount = typeof doc.internal?.getNumberOfPages === 'function' ? doc.internal.getNumberOfPages() : 1;
  if (typeof doc.setPage === 'function') {
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      doc.setPage(pageNumber);
      const footerY = PAGE_HEIGHT - 19;
      doc.setDrawColor(...COLORS.rule.map((channel) => Math.round(channel * 255)));
      doc.setLineWidth(0.6);
      doc.line(MARGIN, PAGE_HEIGHT - 34, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 34);
      drawAt(`ZAM Coffee Operations · ${pageNumber} / ${pageCount}`, PAGE_WIDTH - MARGIN, footerY, 7, COLORS.muted);
    }
  }

  return new Uint8Array(doc.output('arraybuffer'));
}
