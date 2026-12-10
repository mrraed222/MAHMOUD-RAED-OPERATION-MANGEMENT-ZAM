const PROFILE_SELECT = 'id, full_name, email, role, branch_id, employee_number, status, whatsapp_number, avatar_url, receives_branch_reports, shift_type, created_at';

function errorCode(error) {
  return error && typeof error === 'object' && 'code' in error
    ? String(error.code || '')
    : '';
}

export function logSafeCleanupError(error, log = (...args) => console.error(...args)) {
  log('register-employee Auth cleanup failed:', errorCode(error) || 'unknown');
}

export function duplicateRegistrationResponse(error) {
  if (errorCode(error) !== '23505') return null;
  return {
    status: 409,
    error: 'رمز المرور أو أحد الحقول الفريدة مستخدم بالفعل.',
  };
}

export async function persistPendingProfile({
  supabaseAdmin,
  authUserId,
  legacyProfileSchema,
  profile,
  onCleanupError = () => {},
}) {
  const reportCleanupError = error => {
    try {
      onCleanupError(error);
    } catch {
      // Cleanup reporting must not replace the original profile-persistence error.
    }
  };

  const cleanupNewAuthUser = async () => {
    try {
      const { error: cleanupError } = await supabaseAdmin.auth.admin.deleteUser(authUserId);
      if (cleanupError) reportCleanupError(cleanupError);
    } catch (cleanupError) {
      reportCleanupError(cleanupError);
    }
  };

  try {
    let result;
    if (legacyProfileSchema) {
      // Temporary compatibility for the old schema only; remove after cutover.
      result = await supabaseAdmin
        .from('profiles')
        .insert([{
          id: authUserId,
          full_name: profile.full_name,
          employee_number: profile.employee_number,
          email: profile.email,
          whatsapp_number: profile.whatsapp_number,
          passcode: profile.passcode,
          role: profile.role,
          branch_id: profile.branch_id,
          avatar_url: profile.avatar_url,
          status: 'pending',
        }])
        .select(PROFILE_SELECT)
        .single();
    } else {
      result = await supabaseAdmin.rpc('register_pending_profile', {
        p_id: authUserId,
        p_full_name: profile.full_name,
        p_employee_number: profile.employee_number,
        p_email: profile.email,
        p_whatsapp_number: profile.whatsapp_number,
        p_passcode: profile.passcode,
        p_role: profile.role,
        p_branch_id: profile.branch_id,
        p_avatar_url: profile.avatar_url,
      });
    }

    if (result.error) throw result.error;
    return result.data;
  } catch (profileError) {
    await cleanupNewAuthUser();
    throw profileError;
  }
}
