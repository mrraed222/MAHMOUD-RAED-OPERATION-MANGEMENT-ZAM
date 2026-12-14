const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const theme = fs.readFileSync(path.join(root, 'assets/riwaq-theme.css'), 'utf8');
const dashboard = fs.readFileSync(path.join(root, 'dashboard/index.html'), 'utf8');
const localLogoPath = path.join(root, 'assets/logo/zam-logo.png');

function collectHtml(directory, output = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'tools') continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) collectHtml(fullPath, output);
    else if (entry.isFile() && entry.name.endsWith('.html')) output.push(fullPath);
  }
  return output;
}

test('Riwaq table headers use the dark sidebar token with high-contrast text', () => {
  assert.match(theme, /body\.zam-page main table thead th\s*\{[^}]*background:\s*var\(--riwaq-sidebar\)\s*!important;[^}]*color:\s*#fff\s*!important;/s);
});

test('every HTML page containing a table loads the shared Riwaq theme', () => {
  const pages = collectHtml(root).filter(file => /<table\b/i.test(fs.readFileSync(file, 'utf8')));
  assert.ok(pages.length > 0, 'expected to discover the project tables');
  for (const file of pages) {
    const source = fs.readFileSync(file, 'utf8');
    assert.match(source, /riwaq-theme\.css/, `${path.relative(root, file)} must load the shared table styling`);
  }
});

test('the primary dashboard header uses Riwaq dark and the repository logo source', () => {
  assert.match(dashboard, /<header class="dashboard-page-header[^>]*aria-label="رأس لوحة أداء الفروع"/);
  assert.match(dashboard, /header\.dashboard-page-header\s*\{[^}]*background:\s*var\(--riwaq-sidebar\)/s);
  assert.match(dashboard, /src="\.\.\/assets\/logo\/zam-logo\.png"/);
  assert.ok(fs.existsSync(localLogoPath), 'the logo must come from the local project asset');
  const pngHeader = fs.readFileSync(localLogoPath).subarray(0, 24);
  assert.deepEqual([...pngHeader.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(pngHeader.readUInt32BE(16) >= 900, 'the local source should retain high horizontal resolution');
  assert.ok(pngHeader.readUInt32BE(20) >= 1100, 'the local source should retain high vertical resolution');
});

test('all primary page headers use the isolated Riwaq skin and the weekly report stays excluded', () => {
  const targets = [
    'analytics/index.html', 'automation-settings/index.html', 'branch-detail/index.html',
    'branch-visits-history/index.html', 'branch-visits-new/index.html', 'branches-checklists/index.html',
    'checklist-logs/index.html', 'daily-report/index.html', 'dashboard/index.html',
    'employee-profile/index.html', 'forgot-passcode/index.html', 'index.html',
    'inventory-requests/index.html', 'manage-templates/index.html', 'my-checklist/index.html',
    'permissions/index.html', 'register/index.html', 'reports-log/index.html',
    'reports-monitor/index.html', 'supervisor-checklist/index.html', 'supervisor-dashboard/index.html',
  ];
  const headerTheme = fs.readFileSync(path.join(root, 'assets/riwaq-header-theme.css'), 'utf8');
  for (const relative of targets) {
    const source = fs.readFileSync(path.join(root, relative), 'utf8');
    assert.match(source, /riwaq-header-theme\.css/, `${relative} must load the isolated header theme`);
    assert.match(source, /riwaq-page-header/, `${relative} must mark its primary header`);
  }
  assert.match(headerTheme, /\.riwaq-page-header\s*\{/);
  assert.match(headerTheme, /background:\s*var\(--riwaq-sidebar/);
  assert.match(headerTheme, /color:\s*#f4f6f2/);
  assert.match(headerTheme, /border-block-end:\s*3px solid var\(--riwaq-accent/);
  const weekly = fs.readFileSync(path.join(root, 'weekly-report/index.html'), 'utf8');
  assert.doesNotMatch(weekly, /riwaq-header-theme\.css|riwaq-page-header/);
});
