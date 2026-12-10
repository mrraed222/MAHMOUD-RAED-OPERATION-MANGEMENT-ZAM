import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateRegistrationPayload } from '../supabase/functions/register-employee/validation.mjs';

const validPayload = {
  full_name: ' Synthetic Employee ',
  employee_number: 12345,
  email: ' SYNTHETIC@EXAMPLE.INVALID ',
  whatsapp_number: '+966500000000',
  passcode: 'fake-code-123',
  role: 'Supervisor',
  branch_id: '10000000-0000-4000-8000-000000000001',
  avatar_url: 'https://example.invalid/synthetic.png',
};

test('registration input is normalized and returns only validated fields', () => {
  const result = validateRegistrationPayload(validPayload);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.value, {
    full_name: 'Synthetic Employee',
    employee_number: '12345',
    email: 'synthetic@example.invalid',
    whatsapp_number: '+966500000000',
    passcode: 'fake-code-123',
    role: 'Supervisor',
    branch_id: '10000000-0000-4000-8000-000000000001',
    avatar_url: 'https://example.invalid/synthetic.png',
  });
});

test('registration rejects malformed body, names, passcodes and email', () => {
  for (const body of [null, [], 'not-an-object']) assert.ok(validateRegistrationPayload(body).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, full_name: '   ' }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, full_name: 'x'.repeat(121) }).error);
  for (const passcode of ['123', 'x'.repeat(21), '    ', ' fake ']) {
    assert.ok(validateRegistrationPayload({ ...validPayload, passcode }).error, `expected passcode rejection: ${passcode}`);
  }
  for (const email of ['', 'not-an-email', 'x'.repeat(250) + '@example.invalid']) {
    assert.ok(validateRegistrationPayload({ ...validPayload, email }).error, `expected email rejection: ${email}`);
  }
});

test('registration rejects invalid employee number, contact, role, branch and avatar inputs', () => {
  assert.ok(validateRegistrationPayload({ ...validPayload, employee_number: ' '.repeat(3) }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, employee_number: 'x'.repeat(33) }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, whatsapp_number: 966500000000 }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, whatsapp_number: 'x'.repeat(33) }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, role: 'Owner' }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, branch_id: 'not-a-uuid' }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, avatar_url: 'http://example.invalid/photo.png' }).error);
  assert.ok(validateRegistrationPayload({ ...validPayload, avatar_url: 'javascript:alert(1)' }).error);
});

test('optional branch, WhatsApp and avatar default safely; absent role defaults to Barista', () => {
  const result = validateRegistrationPayload({ ...validPayload, role: '', branch_id: '', whatsapp_number: '', avatar_url: '' });
  assert.equal(result.error, undefined);
  assert.equal(result.value.role, 'Barista');
  assert.equal(result.value.branch_id, null);
  assert.equal(result.value.whatsapp_number, null);
  assert.equal(result.value.avatar_url, null);
});

test('Edge Function keeps registration pending, checks hashed-code RPCs, and cleans up failed Auth creation', async () => {
  const source = await readFile(new URL('../supabase/functions/register-employee/index.ts', import.meta.url), 'utf8');
  const persistence = await readFile(new URL('../supabase/functions/register-employee/profile-persistence.mjs', import.meta.url), 'utf8');
  assert.match(source, /persistPendingProfile/);
  assert.match(source, /onCleanupError:\s*logSafeCleanupError/);
  assert.match(persistence, /status:\s*'pending'/);
  assert.match(source, /rpc\('profiles_passcode_exists'/);
  assert.match(source, /if\s*\(passcodeLookupError\s*&&\s*!legacyProfileSchema\)\s*throw passcodeLookupError/);
  assert.match(persistence, /rpc\('register_pending_profile'/);
  assert.match(source, /isMissingPasscodeRpc/);
  assert.match(source, /if\s*\(emailLookupError\)\s*throw emailLookupError/);
  assert.match(source, /if\s*\(numberLookupError\)\s*throw numberLookupError/);
  assert.match(persistence, /deleteUser\(authUserId\)/);
  assert.match(persistence, /export function logSafeCleanupError/);
  assert.match(source, /duplicateRegistrationResponse/);
  assert.doesNotMatch(source, /console\.error\(err\)/);
  assert.match(source, /Never log request bodies, passcodes, hashes/);
});
