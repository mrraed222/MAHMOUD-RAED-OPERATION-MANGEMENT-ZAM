const encoder = new TextEncoder();

export async function fingerprintTurnstileToken(token, pepper, cryptoImpl = globalThis.crypto) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return null;
  if (typeof pepper !== 'string' || encoder.encode(pepper).byteLength < 32) return null;
  if (!cryptoImpl?.subtle) return null;

  try {
    const key = await cryptoImpl.subtle.importKey(
      'raw',
      encoder.encode(pepper),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const signature = await cryptoImpl.subtle.sign('HMAC', key, encoder.encode(token));
    return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

export async function reserveTurnstileTokenOnce(client, token, pepper, cryptoImpl = globalThis.crypto) {
  const fingerprint = await fingerprintTurnstileToken(token, pepper, cryptoImpl);
  if (!fingerprint || typeof client?.rpc !== 'function') {
    return { ok: false, accepted: false };
  }

  try {
    const { data, error } = await client.rpc('consume_turnstile_token', {
      p_token_fingerprint: fingerprint,
    });
    if (error || typeof data !== 'boolean') return { ok: false, accepted: false };
    return { ok: true, accepted: data };
  } catch {
    return { ok: false, accepted: false };
  }
}
