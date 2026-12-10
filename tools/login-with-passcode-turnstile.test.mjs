import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTurnstileAllowedHostnames,
  verifyTurnstileToken,
} from '../supabase/functions/login-with-passcode/turnstile.mjs';

const validConfig = {
  secretKey: 'test-secret-not-for-production',
  allowedHostnames: 'zam.example.com, localhost',
};
const jsonResponse = body => ({ ok: true, async json() { return body; } });

 test('allowed hostnames are explicit, normalized, and reject wildcard or URL forms', () => {
  assert.deepEqual(parseTurnstileAllowedHostnames(' ZAM.example.com,localhost,zam.example.com '), [
    'zam.example.com', 'localhost',
  ]);
  assert.equal(parseTurnstileAllowedHostnames(''), null);
  assert.equal(parseTurnstileAllowedHostnames('*.example.com'), null);
  assert.equal(parseTurnstileAllowedHostnames('https://zam.example.com'), null);
  assert.equal(parseTurnstileAllowedHostnames('zam.example.com:443'), null);
});

test('submits each token to Siteverify without an IP header and requires action and hostname', async () => {
  let request;
  const result = await verifyTurnstileToken('fresh-token', {
    ...validConfig,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return jsonResponse({ success: true, hostname: 'zam.example.com', action: 'login' });
    },
  });
  assert.deepEqual(result, { verified: true });
  assert.equal(request.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), {
    secret: validConfig.secretKey,
    response: 'fresh-token',
  });
  assert.equal('remoteip' in JSON.parse(request.options.body), false);
});

test('rejects unsuccessful, wrong-action, wrong-hostname, and malformed Siteverify responses', async t => {
  const cases = [
    ['provider rejected token', { success: false, 'error-codes': ['timeout-or-duplicate'] }],
    ['wrong action', { success: true, hostname: 'zam.example.com', action: 'signup' }],
    ['wrong hostname', { success: true, hostname: 'other.example.com', action: 'login' }],
    ['missing context fields', { success: true }],
    ['array payload', []],
  ];
  for (const [name, body] of cases) {
    await t.test(name, async () => {
      const result = await verifyTurnstileToken('fresh-token', {
        ...validConfig,
        fetchImpl: async () => jsonResponse(body),
      });
      assert.equal(result.verified, false);
      assert.equal(result.status, 403);
    });
  }
});

test('fails closed for missing config, missing or oversized tokens, HTTP errors, and network errors', async t => {
  const cases = [
    ['missing secret', () => verifyTurnstileToken('token', { allowedHostnames: 'zam.example.com' })],
    ['missing allowlist', () => verifyTurnstileToken('token', { secretKey: 'secret' })],
    ['empty token', () => verifyTurnstileToken('  ', { ...validConfig, fetchImpl: async () => jsonResponse({}) })],
    ['oversized token', () => verifyTurnstileToken('x'.repeat(2049), { ...validConfig, fetchImpl: async () => jsonResponse({}) })],
    ['provider HTTP error', () => verifyTurnstileToken('token', { ...validConfig, fetchImpl: async () => ({ ok: false }) })],
    ['provider network error', () => verifyTurnstileToken('token', { ...validConfig, fetchImpl: async () => { throw new Error('private network detail'); } })],
  ];
  for (const [name, run] of cases) {
    await t.test(name, async () => {
      const result = await run();
      assert.equal(result.verified, false);
      assert.ok([403, 503].includes(result.status));
      assert.equal(JSON.stringify(result).includes('private network detail'), false);
    });
  }
});
