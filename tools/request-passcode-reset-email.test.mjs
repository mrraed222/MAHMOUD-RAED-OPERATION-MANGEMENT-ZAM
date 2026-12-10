import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResetRequestEmail, escapeHtml } from '../supabase/functions/request-passcode-reset/email-template.mjs';

test('escapes every dynamic value inserted into the reset-request HTML', () => {
  const message = buildResetRequestEmail({
    full_name: '<img src=x onerror="alert(1)"> & O\'Reilly',
    role: '<svg onload=alert(2)>"admin"</svg>',
    branches: { name: '</p><script>alert(3)</script>' },
    email: 'person@example.invalid"><img src=x onerror=alert(4)>',
  });

  assert.match(message.html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; O&#39;Reilly/);
  assert.match(message.html, /&lt;svg onload=alert\(2\)&gt;&quot;admin&quot;&lt;\/svg&gt;/);
  assert.match(message.html, /&lt;\/p&gt;&lt;script&gt;alert\(3\)&lt;\/script&gt;/);
  assert.match(message.html, /person@example\.invalid&quot;&gt;&lt;img src=x onerror=alert\(4\)&gt;/);
  assert.doesNotMatch(message.html, /<\s*(?:img|svg|script)\b/i);
  assert.doesNotMatch(message.html, /<(?:img|svg|script)\b[^>]*\bon(?:error|load)\s*=/i);
});

test('uses a safe branch fallback and handles absent profile values', () => {
  const message = buildResetRequestEmail({});
  assert.match(message.html, /<p><b>الفرع:<\/b> غير محدد<\/p>/);
  assert.match(message.html, /<p><b>الموظف:<\/b> <\/p>/);
  assert.match(message.html, /<p><b>الإيميل:<\/b> <\/p>/);
  assert.equal(message.subject, 'طلب إعادة تعيين رمز مرور - موظف');
});

test('removes control characters from the subject name and caps its length', () => {
  const message = buildResetRequestEmail({ full_name: 'Raed\r\nBcc: attacker@example.invalid' + 'x'.repeat(150) });
  assert.equal(message.subject.includes('\r'), false);
  assert.equal(message.subject.includes('\n'), false);
  assert.equal(message.subject.length, 'طلب إعادة تعيين رمز مرور - '.length + 120);
});

test('escapeHtml covers ampersands, angle brackets, both quotes, and apostrophes', () => {
  assert.equal(escapeHtml('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
});
