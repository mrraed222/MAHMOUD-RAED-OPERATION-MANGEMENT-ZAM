// Professional management-summary PDF for scheduled automations.
// Same identity as the shift-supervisor report: green header, gold accent,
// KPI cards and curved-corner grid tables.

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
  red: [0.64, 0.14, 0.11],
};

function cleanText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function buildAutomationSummaryPdf({ jsPDF, fontBase64, logoDataUri, title, subtitle, kpis = [], tables = [], charts = [] }) {
  const doc = new jsPDF({ unit: 'pt', format: [PAGE_WIDTH, PAGE_HEIGHT], compress: true, putOnlyUsedFonts: false });
  doc.addFileToVFS(FONT_FILE, fontBase64);
  doc.addFont(FONT_FILE, FONT_NAME, 'normal');
  doc.setFont(FONT_NAME, 'normal');
  let y = HEADER_HEIGHT + 22;
  let pageNumber = 1;

  function setTextStyle(size, color = COLORS.ink) {
    doc.setFont(FONT_NAME, 'normal');
    doc.setFontSize(size);
    doc.setTextColor(...color.map((channel) => Math.round(channel * 255)));
  }
  const widthCache = new Map();
  function measure(text, size) {
    const key = `${size}|${text}`;
    const cached = widthCache.get(key);
    if (cached !== undefined) return cached;
    doc.setFont(FONT_NAME, 'normal');
    doc.setFontSize(size);
    const width = doc.getTextWidth(text);
    widthCache.set(key, width);
    return width;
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
    doc.setFillColor(194, 158, 82);
    doc.rect(0, HEADER_HEIGHT - 3, PAGE_WIDTH, 3, 'F');
    if (logoDataUri && typeof doc.addImage === 'function') {
      try {
        if (typeof doc.getImageProperties === 'function') doc.getImageProperties(logoDataUri);
        roundedBox(MARGIN, 23, 52, 70, COLORS.white, COLORS.white, 10);
        doc.addImage(logoDataUri, 'PNG', MARGIN + 4, 26, 44, 64, undefined, 'FAST');
      } catch { /* logo is optional */ }
    }
    const textRight = PAGE_WIDTH - MARGIN;
    drawAt('ZAM Coffee Operations', textRight, 30, 9, [0.75, 0.86, 0.79]);
    drawAt(cleanText(title), textRight, 62, 21, COLORS.white);
    doc.setFillColor(194, 158, 82);
    doc.rect(textRight - 56, 72, 56, 2.5, 'F');
    drawAt(cleanText(subtitle), textRight, 92, 9.5, [0.88, 0.94, 0.9]);
  }
  function addPage() {
    doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pageNumber += 1;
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
      if (chunk && measure(next, size) > maxWidth) { lines.push(chunk); chunk = char; }
      else chunk = next;
    }
    if (chunk) lines.push(chunk);
    return lines;
  }
  function wrapText(value, size, maxWidth) {
    const text = cleanText(value) || '—';
    const lines = [];
    let current = '';
    let currentWidth = 0;
    const spaceWidth = measure(' ', size);
    for (const word of text.split(' ')) {
      const wordWidth = measure(word, size);
      const candidateWidth = current ? currentWidth + spaceWidth + wordWidth : wordWidth;
      if (candidateWidth <= maxWidth) {
        current = current ? `${current} ${word}` : word;
        currentWidth = candidateWidth;
        continue;
      }
      if (current) lines.push(current);
      current = '';
      currentWidth = 0;
      if (wordWidth <= maxWidth) { current = word; currentWidth = wordWidth; }
      else {
        const pieces = splitLongWord(word, size, maxWidth);
        lines.push(...pieces.slice(0, -1));
        current = pieces.at(-1) || '';
        currentWidth = measure(current, size);
      }
    }
    if (current) lines.push(current);
    return lines.length ? lines : ['—'];
  }
  function addSection(sectionTitle) {
    ensureSpace(96);
    y += 26;
    drawAt(sectionTitle, PAGE_WIDTH - MARGIN, y, 12, COLORS.green);
    y += 9;
    doc.setDrawColor(...COLORS.rule.map((channel) => Math.round(channel * 255)));
    doc.setLineWidth(0.7);
    doc.line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
    y += 14;
  }
  function drawKpis() {
    if (!kpis.length) return;
    const gap = 8;
    const perRow = 3;
    const width = (CONTENT_WIDTH - gap * (perRow - 1)) / perRow;
    const height = 66;
    kpis.forEach((kpi, index) => {
      const column = index % perRow;
      if (column === 0) ensureSpace(height + 8);
      const x = MARGIN + (perRow - 1 - column) * (width + gap);
      const top = y;
      roundedBox(x, top, width, height, COLORS.greenLight, COLORS.greenBorder, 9);
      drawAt(cleanText(kpi.label), x + width - 12, top + 20, 8, COLORS.muted);
      drawAt(cleanText(kpi.value), x + width - 12, top + 43, 15, kpi.alert ? COLORS.red : COLORS.green);
      if (kpi.detail) drawAt(cleanText(kpi.detail), x + width - 12, top + 58, 7.5, COLORS.muted);
      if (column === perRow - 1 || index === kpis.length - 1) y = top + height + 8;
    });
  }
  function drawTable(columns, rows, emptyMessage) {
    if (!rows.length) {
      ensureSpace(24);
      y += 16;
      drawAt(emptyMessage, PAGE_WIDTH - MARGIN, y, 9.5, COLORS.muted);
      y += 8;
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
      if (typeof doc.roundedRect === 'function') doc.roundedRect(left, top, CONTENT_WIDTH, bottom - top, r, r, 'S');
      else doc.rect(left, top, CONTENT_WIDTH, bottom - top, 'S');
      segmentTop = null;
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
          const x = align === 'center' ? rightEdges[index] - widths[index] / 2 : rightEdges[index] - cellPaddingX;
          drawAt(line, x, top + cellPaddingY + 8 + lineIndex * lineHeight, 8, COLORS.white, align);
        });
      });
      drawGrid(top, headerHeight);
      y = top + headerHeight;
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
        const available = Math.floor((PAGE_HEIGHT - FOOTER_RESERVE - y - cellPaddingY * 2) / lineHeight);
        if (available < 1) { finishSegment(); addPage(); drawHeader(); continue; }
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
            const x = align === 'center' ? rightEdges[index] - widths[index] / 2 : rightEdges[index] - cellPaddingX;
            drawAt(line, x, top + cellPaddingY + 8 + lineIndex * lineHeight, fontSize, COLORS.ink, align);
          });
        });
        drawGrid(top, rowHeight);
        y = top + rowHeight;
        offset += take;
        if (offset < lineCount) { finishSegment(); addPage(); drawHeader(); }
      }
    });
    finishSegment();
    y += 6;
  }

  function drawChart(chart) {
    addSection(cleanText(chart.title));
    const bars = [...(chart.bars || [])].sort((a, b) => b.percent - a.percent);
    if (!bars.length) {
      ensureSpace(24);
      y += 16;
      drawAt(chart.emptyMessage || 'لا توجد بيانات.', PAGE_WIDTH - MARGIN, y, 9.5, COLORS.muted);
      y += 8;
      return;
    }
    const labelWidth = 118;
    const valueWidth = 86;
    const trackWidth = CONTENT_WIDTH - labelWidth - valueWidth - 16;
    const rowHeight = 30;
    bars.forEach((bar, index) => {
      ensureSpace(rowHeight + 4);
      const top = y;
      const pct = Math.max(0, Math.min(100, Number(bar.percent) || 0));
      drawAt(`${index + 1}. ${cleanText(bar.label)}`, PAGE_WIDTH - MARGIN, top + 13, 9.5, COLORS.ink);
      const trackRight = PAGE_WIDTH - MARGIN - labelWidth;
      const trackX = trackRight - trackWidth;
      roundedBox(trackX, top + 3, trackWidth, 12, [0.89, 0.92, 0.9], [0.89, 0.92, 0.9], 6);
      if (pct > 0) {
        const fill = pct >= 80 ? COLORS.green : pct >= 50 ? [0.79, 0.54, 0.11] : COLORS.red;
        roundedBox(trackRight - trackWidth * pct / 100, top + 3, trackWidth * pct / 100, 12, fill, fill, 6);
      }
      drawAt(`${pct}%${bar.detail ? ` · ${cleanText(bar.detail)}` : ''}`, trackX - 8, top + 13, 9, COLORS.muted);
      y = top + rowHeight;
    });
    y += 4;
  }

  drawPageHeader();
  drawKpis();
  for (const table of tables) {
    addSection(cleanText(table.title));
    drawTable(table.columns, table.rows, table.emptyMessage || 'لا توجد بيانات.');
  }
  for (const chart of charts) drawChart(chart);

  const totalPages = doc.getNumberOfPages ? doc.getNumberOfPages() : pageNumber;
  for (let page = 1; page <= totalPages; page += 1) {
    if (typeof doc.setPage === 'function') doc.setPage(page);
    doc.setDrawColor(...COLORS.rule.map((channel) => Math.round(channel * 255)));
    doc.setLineWidth(0.7);
    doc.line(MARGIN, PAGE_HEIGHT - 38, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 38);
    drawAt(`ZAM Coffee Operations · ${page} / ${totalPages}`, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 24, 8, COLORS.muted);
  }
  return new Uint8Array(doc.output('arraybuffer'));
}
