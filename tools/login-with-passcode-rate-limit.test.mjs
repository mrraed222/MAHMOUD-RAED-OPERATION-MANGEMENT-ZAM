import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authenticateWithEmployeePasscode,
  LOGIN_FAILURE_POLICY,
  normalizeEmployeeNumber,
} from '../supabase/functions/login-with-passcode/rate-limit.mjs';

const rpcClient = handler => ({
  calls: [],
  async rpc(name, args) {
    this.calls.push({ name, args });
    return handler(name, args);
  },
});
const row = (overrides = {}) => ({
  allowed: true,
  authenticated: false,
  retry_after_seconds: 0,
  profile: null,
  ...overrides,
});

test('failure policy is exactly five failures per 15 minutes and twenty per 24 hours', () => {
  assert.deepEqual(LOGIN_FAILURE_POLICY, {
    shortWindowSeconds: 900,
    shortMaxFailures: 5,
    longWindowSeconds: 86400,
    longMaxFailures: 20,
  });
});

test('employee normalization trims only, preserves leading zeros and case, and rejects controls', () => {
  assert.equal(normalizeEmployeeNumber('  00104  '), '00104');
  assert.equal(normalizeEmployeeNumber(' Ab-12 '), 'Ab-12');
  assert.equal(normalizeEmployeeNumber(''), null);
  assert.equal(normalizeEmployeeNumber('  '), null);
  assert.equal(normalizeEmployeeNumber('a'.repeat(33)), null);
  assert.equal(normalizeEmployeeNumber('ID\n1'), null);
  assert.equal(normalizeEmployeeNumber(104), null);
});

test('calls one atomic service RPC with the normalized employee number and raw submitted passcode', async () => {
  const client = rpcClient(async () => ({ data: [row()], error: null }));
  const result = await authenticateWithEmployeePasscode(client, ' 00104 ', 'wrong-code');
  assert.deepEqual(result, { ok: true, authenticated: false, throttled: false });
  assert.deepEqual(client.calls, [{
    name: 'login_with_employee_passcode',
    args: { p_employee_number: '00104', p_passcode: 'wrong-code' },
  }]);
  assert.doesNotMatch(JSON.stringify(client.calls), /x-forwarded-for|cf-connecting-ip/i);
});

test('returns a safe profile only when the atomic RPC authenticates the credentials', async () => {
  const profile = { id: 'profile-1', status: 'active', role: 'Barista' };
  const client = rpcClient(async () => ({ data: [row({ authenticated: true, profile })], error: null }));
  assert.deepEqual(await authenticateWithEmployeePasscode(client, '104', '1234'), {
    ok: true, authenticated: true, profile,
  });
});

test('returns a generic throttle decision without exposing the employee number or retry delay', async () => {
  const client = rpcClient(async () => ({ data: [row({ allowed: false, retry_after_seconds: 140 })], error: null }));
  const result = await authenticateWithEmployeePasscode(client, 'PRIVATE-EMP-007', 'wrong');
  assert.deepEqual(result, { ok: true, authenticated: false, throttled: true });
  assert.equal(JSON.stringify(result).includes('PRIVATE-EMP-007'), false);
  assert.equal(JSON.stringify(result).includes('140'), false);
});

test('rejects invalid input before calling the RPC', async () => {
  const client = rpcClient(async () => ({ data: [row()], error: null }));
  assert.deepEqual(await authenticateWithEmployeePasscode(client, ' ', 'wrong'), { ok: false, status: 400 });
  assert.deepEqual(await authenticateWithEmployeePasscode(client, '104', null), { ok: false, status: 400 });
  assert.deepEqual(client.calls, []);
});

test('fails closed on RPC errors, exceptions, and malformed responses without exposing details', async t => {
  const cases = [
    ['returned error', async () => ({ data: null, error: { message: 'sensitive database detail' } })],
    ['thrown error', async () => { throw new Error('private error detail'); }],
    ['missing result', async () => ({ data: [], error: null })],
    ['multiple rows', async () => ({ data: [row(), row()], error: null })],
    ['malformed booleans', async () => ({ data: [row({ allowed: 'true' })], error: null })],
    ['negative retry', async () => ({ data: [row({ allowed: false, retry_after_seconds: -1 })], error: null })],
    ['throttle without delay', async () => ({ data: [row({ allowed: false, retry_after_seconds: 0 })], error: null })],
    ['success without profile', async () => ({ data: [row({ authenticated: true })], error: null })],
    ['profile on failed login', async () => ({ data: [row({ profile: { id: 'private', status: 'active' } })], error: null })],
  ];
  for (const [name, handler] of cases) {
    await t.test(name, async () => {
      const client = rpcClient(handler);
      const result = await authenticateWithEmployeePasscode(client, '104', 'wrong');
      assert.deepEqual(result, { ok: false, status: 503 });
      assert.equal(JSON.stringify(result).includes('private'), false);
      assert.equal(JSON.stringify(result).includes('sensitive'), false);
    });
  }
});
