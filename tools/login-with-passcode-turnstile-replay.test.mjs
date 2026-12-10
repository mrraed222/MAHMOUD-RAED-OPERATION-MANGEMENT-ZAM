import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  fingerprintTurnstileToken,
  reserveTurnstileTokenOnce,
} from '../supabase/functions/login-with-passcode/turnstile-token-replay.mjs';

const pepper = 'unit-test-pepper-with-at-least-32-bytes';

test('Turnstile fingerprints are keyed, fixed-width, and do not reveal tokens', async () => {
  const token = 'synthetic-fresh-turnstile-token';
  const fingerprint = await fingerprintTurnstileToken(token, pepper, webcrypto);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.notEqual(fingerprint, token);
  assert.notEqual(
    fingerprint,
    await fingerprintTurnstileToken(token, 'another-test-pepper-with-at-least-32-bytes', webcrypto),
  );
  assert.notEqual(
    fingerprint,
    await fingerprintTurnstileToken('different-token', pepper, webcrypto),
  );
});

test('a token can be reserved only once and RPC receives only the fingerprint', async () => {
  const seen = new Set();
  const calls = [];
  const client = {
    async rpc(name, args) {
      calls.push({ name, args });
      const fingerprint = args.p_token_fingerprint;
      const inserted = !seen.has(fingerprint);
      seen.add(fingerprint);
      return { data: inserted, error: null };
    },
  };
  const token = 'synthetic-fresh-turnstile-token';

  assert.deepEqual(await reserveTurnstileTokenOnce(client, token, pepper, webcrypto), {
    ok: true,
    accepted: true,
  });
  assert.deepEqual(await reserveTurnstileTokenOnce(client, token, pepper, webcrypto), {
    ok: true,
    accepted: false,
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.name === 'consume_turnstile_token'));
  assert.ok(calls.every(call => /^[0-9a-f]{64}$/.test(call.args.p_token_fingerprint)));
  assert.equal(JSON.stringify(calls).includes(token), false);
});

test('missing/weak pepper, malformed token, RPC errors, and malformed responses fail closed', async t => {
  let rpcCalls = 0;
  const client = {
    async rpc() {
      rpcCalls += 1;
      return { data: true, error: null };
    },
  };
  const invalidInputs = [
    ['missing pepper', 'token', undefined],
    ['short pepper', 'token', 'short'],
    ['empty token', '', pepper],
    ['oversized token', 'x'.repeat(2049), pepper],
  ];
  for (const [name, token, key] of invalidInputs) {
    await t.test(name, async () => {
      assert.deepEqual(await reserveTurnstileTokenOnce(client, token, key, webcrypto), {
        ok: false,
        accepted: false,
      });
    });
  }
  assert.equal(rpcCalls, 0);

  assert.deepEqual(await reserveTurnstileTokenOnce({
    async rpc() { return { data: null, error: new Error('private database detail') }; },
  }, 'token', pepper, webcrypto), { ok: false, accepted: false });
  assert.deepEqual(await reserveTurnstileTokenOnce({
    async rpc() { throw new Error('private network detail'); },
  }, 'token', pepper, webcrypto), { ok: false, accepted: false });
  assert.deepEqual(await reserveTurnstileTokenOnce({
    async rpc() { return { data: 'true', error: null }; },
  }, 'token', pepper, webcrypto), { ok: false, accepted: false });
});
