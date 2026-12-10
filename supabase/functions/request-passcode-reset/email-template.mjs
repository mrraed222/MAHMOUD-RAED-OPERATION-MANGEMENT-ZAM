const HTML_ENTITIES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => HTML_ENTITIES[character]);
}

function safeSubjectName(value) {
  const normalized = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return normalized || 'موظف';
}

export function buildResetRequestEmail(profile) {
  const fullName = escapeHtml(profile?.full_name);
  const role = escapeHtml(profile?.role);
  const branchName = escapeHtml(profile?.branches?.name || 'غير محدد');
  const email = escapeHtml(profile?.email);

  return {
    subject: `طلب إعادة تعيين رمز مرور - ${safeSubjectName(profile?.full_name)}`,
    html: `<div dir="rtl" style="font-family:sans-serif">
            <h2>طلب إعادة تعيين رمز مرور</h2>
            <p><b>الموظف:</b> ${fullName}</p>
            <p><b>الدور:</b> ${role}</p>
            <p><b>الفرع:</b> ${branchName}</p>
            <p><b>الإيميل:</b> ${email}</p>
            <p>الموظف طلب إعادة تعيين رمز المرور الخاص به. ادخل على صفحة الأذونات والصلاحيات وحدد رمزًا جديدًا له.</p>
          </div>`,
  };
}
