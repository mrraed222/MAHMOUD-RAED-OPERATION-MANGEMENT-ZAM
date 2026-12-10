import test from 'node:test';
import assert from 'node:assert/strict';
import { profileLoginRejection } from '../supabase/functions/login-with-passcode/profile-status.mjs';

test('only active profiles may receive a login magic link', () => {
  assert.equal(profileLoginRejection('active'), null);
  assert.deepEqual(profileLoginRejection('pending'), {
    status: 403,
    error: 'حسابك لسة قيد المراجعة من الإدارة. هيتم التواصل معاك قريبًا.',
  });
  assert.deepEqual(profileLoginRejection('rejected'), {
    status: 403,
    error: 'حسابك غير مفعّل. تواصل مع الإدارة.',
  });
  for (const status of ['suspended', 'disabled', 'unknown', null, undefined]) {
    assert.deepEqual(profileLoginRejection(status), {
      status: 403,
      error: 'حسابك غير نشط. تواصل مع الإدارة.',
    });
  }
});
