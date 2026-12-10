export function profileLoginRejection(status) {
  if (status === 'active') return null;
  if (status === 'pending') {
    return {
      status: 403,
      error: 'حسابك لسة قيد المراجعة من الإدارة. هيتم التواصل معاك قريبًا.',
    };
  }
  if (status === 'rejected') {
    return {
      status: 403,
      error: 'حسابك غير مفعّل. تواصل مع الإدارة.',
    };
  }
  return {
    status: 403,
    error: 'حسابك غير نشط. تواصل مع الإدارة.',
  };
}
