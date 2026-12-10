export const LOGIN_FAILURE_POLICY = Object.freeze({
  shortWindowSeconds: 15 * 60,
  shortMaxFailures: 5,
  longWindowSeconds: 24 * 60 * 60,
  longMaxFailures: 20,
});

export function normalizeEmployeeNumber(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > 32 || /[\u0000-\u001f\u007f]/.test(normalized)) return null;
  return normalized;
}

/**
 * The database RPC serializes per-employee verification, checks the rolling
 * failure windows, and records only a wrong passcode for a known employee.
 */
export async function authenticateWithEmployeePasscode(client, employeeNumber, passcode) {
  const normalizedEmployeeNumber = normalizeEmployeeNumber(employeeNumber);
  if (!normalizedEmployeeNumber || typeof passcode !== 'string') {
    return { ok: false, status: 400 };
  }

  try {
    const { data, error } = await client.rpc('login_with_employee_passcode', {
      p_employee_number: normalizedEmployeeNumber,
      p_passcode: passcode,
    });
    if (error) return { ok: false, status: 503 };

    const row = Array.isArray(data) && data.length === 1 ? data[0] : null;
    if (!row || typeof row.allowed !== 'boolean' || typeof row.authenticated !== 'boolean' ||
        !Number.isInteger(row.retry_after_seconds) || row.retry_after_seconds < 0) {
      return { ok: false, status: 503 };
    }
    if (!row.allowed) {
      if (row.retry_after_seconds < 1 || row.authenticated || row.profile != null) {
        return { ok: false, status: 503 };
      }
      return { ok: true, authenticated: false, throttled: true };
    }
    if (row.retry_after_seconds !== 0) return { ok: false, status: 503 };
    if (!row.authenticated) {
      if (row.profile != null) return { ok: false, status: 503 };
      return { ok: true, authenticated: false, throttled: false };
    }
    if (!row.profile || typeof row.profile !== 'object' || Array.isArray(row.profile) ||
        typeof row.profile.id !== 'string' || typeof row.profile.status !== 'string') {
      return { ok: false, status: 503 };
    }
    return { ok: true, authenticated: true, profile: row.profile };
  } catch {
    return { ok: false, status: 503 };
  }
}
