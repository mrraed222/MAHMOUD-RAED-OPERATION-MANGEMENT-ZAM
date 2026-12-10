const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_TOKEN_LENGTH = 2048;

export function parseTurnstileAllowedHostnames(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const hostnames = value.split(',').map(hostname => hostname.trim().toLowerCase());
  if (!hostnames.length || hostnames.some(hostname =>
    !hostname || hostname.includes('*') || hostname.includes('/') || hostname.includes(':') ||
    !/^[a-z0-9.-]+$/.test(hostname) || hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')
  )) return null;
  return [...new Set(hostnames)];
}

/**
 * Validate each login token server-side. The request's client IP and forwarding headers
 * are intentionally not sent to Cloudflare or used as a trust signal.
 */
export async function verifyTurnstileToken(token, {
  secretKey,
  allowedHostnames,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
} = {}) {
  const expectedHostnames = parseTurnstileAllowedHostnames(allowedHostnames);
  if (typeof secretKey !== 'string' || secretKey.trim().length < 1 ||
      !expectedHostnames || typeof fetchImpl !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    return { verified: false, status: 503, reason: 'configuration' };
  }
  if (typeof token !== 'string' || token.trim().length < 1 || token.length > MAX_TOKEN_LENGTH) {
    return { verified: false, status: 403, reason: 'invalid_token' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: secretKey, response: token }),
      signal: controller.signal,
    });
    if (!response?.ok || typeof response.json !== 'function') {
      return { verified: false, status: 503, reason: 'siteverify_unavailable' };
    }
    const result = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.success !== true) {
      return { verified: false, status: 403, reason: 'invalid_token' };
    }
    const hostname = typeof result.hostname === 'string' ? result.hostname.toLowerCase() : '';
    if (!expectedHostnames.includes(hostname) || result.action !== 'login') {
      return { verified: false, status: 403, reason: 'context_mismatch' };
    }
    return { verified: true };
  } catch {
    return { verified: false, status: 503, reason: 'siteverify_unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}
