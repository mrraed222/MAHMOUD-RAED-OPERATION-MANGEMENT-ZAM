const ALLOWED_ROLES = new Set(['Barista', 'Supervisor', 'Kitchen', 'Waiter']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validateRegistrationPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'بيانات التسجيل غير صالحة.' };
  }

  const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : '';
  if (!fullName || fullName.length > 120) return { error: 'الاسم مطلوب ويجب ألا يتجاوز 120 حرفًا.' };

  const passcode = body.passcode;
  if (typeof passcode !== 'string' || passcode.length < 4 || passcode.length > 20 || !passcode.trim() || passcode !== passcode.trim()) {
    return { error: 'رمز المرور مطلوب ويجب أن يكون من 4 إلى 20 حرفًا دون مسافات في بدايته أو نهايته.' };
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'أدخل بريدًا إلكترونيًا صالحًا.' };
  }

  const employeeNumber = typeof body.employee_number === 'string' || typeof body.employee_number === 'number'
    ? String(body.employee_number).trim()
    : '';
  if (!employeeNumber || employeeNumber.length > 32 || /[\u0000-\u001f\u007f]/.test(employeeNumber)) {
    return { error: 'الرقم الوظيفي مطلوب ويجب ألا يتجاوز 32 خانة.' };
  }

  const whatsappNumber = body.whatsapp_number == null || body.whatsapp_number === ''
    ? null
    : (typeof body.whatsapp_number === 'string' ? body.whatsapp_number.trim() : null);
  if (body.whatsapp_number != null && body.whatsapp_number !== '' && whatsappNumber == null) {
    return { error: 'رقم واتساب غير صالح.' };
  }
  if (whatsappNumber && whatsappNumber.length > 32) return { error: 'رقم واتساب طويل جدًا.' };

  const role = body.role == null || body.role === '' ? 'Barista' : body.role;
  if (typeof role !== 'string' || !ALLOWED_ROLES.has(role)) return { error: 'الدور المطلوب غير متاح للتسجيل.' };

  const branchId = body.branch_id == null || body.branch_id === '' ? null : body.branch_id;
  if (branchId !== null && (typeof branchId !== 'string' || !UUID_PATTERN.test(branchId))) {
    return { error: 'الفرع المحدد غير صالح.' };
  }

  const avatarUrl = body.avatar_url == null || body.avatar_url === '' ? null : body.avatar_url;
  if (avatarUrl !== null) {
    if (typeof avatarUrl !== 'string' || avatarUrl.length > 2048) return { error: 'رابط الصورة غير صالح.' };
    try {
      const parsed = new URL(avatarUrl);
      if (parsed.protocol !== 'https:') return { error: 'يجب أن يكون رابط الصورة آمنًا (HTTPS).' };
    } catch {
      return { error: 'رابط الصورة غير صالح.' };
    }
  }

  return {
    value: {
      full_name: fullName,
      employee_number: employeeNumber,
      email,
      whatsapp_number: whatsappNumber,
      passcode,
      role,
      branch_id: branchId,
      avatar_url: avatarUrl
    }
  };
}
