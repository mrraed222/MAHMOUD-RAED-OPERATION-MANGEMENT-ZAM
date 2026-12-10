import test from 'node:test';
import assert from 'node:assert/strict';
import {
  duplicateRegistrationResponse,
  logSafeCleanupError,
  persistPendingProfile,
} from '../supabase/functions/register-employee/profile-persistence.mjs';

const authUserId = '10000000-0000-4000-8000-000000000099';
const profile = {
  full_name: 'Synthetic Employee',
  employee_number: '12345',
  email: 'synthetic@example.invalid',
  whatsapp_number: null,
  passcode: 'synthetic-only-passcode',
  role: 'Supervisor',
  branch_id: null,
  avatar_url: null,
};

function makeClient({
  rpcResult = { data: { id: authUserId, status: 'pending' }, error: null },
  rpcThrows,
  deleteResult = { error: null },
  deleteThrows,
  insertResult = { data: { id: authUserId, status: 'pending' }, error: null },
  insertThrows,
} = {}) {
  const calls = { deleted: [], rpc: [], inserts: [] };
  const client = {
    auth: {
      admin: {
        deleteUser: async id => {
          calls.deleted.push(id);
          if (deleteThrows) throw deleteThrows;
          return deleteResult;
        },
      },
    },
    rpc: async (...args) => {
      calls.rpc.push(args);
      if (rpcThrows) throw rpcThrows;
      return rpcResult;
    },
    from: table => {
      const query = {
        insert: rows => {
          calls.inserts.push({ table, rows });
          return query;
        },
        select: columns => {
          calls.selectedColumns = columns;
          return query;
        },
        single: async () => {
          if (insertThrows) throw insertThrows;
          return insertResult;
        },
      };
      return query;
    },
  };
  return { client, calls };
}

const persist = (client, options = {}) => persistPendingProfile({
  supabaseAdmin: client,
  authUserId,
  legacyProfileSchema: false,
  profile,
  ...options,
});

test('a returned RPC persistence error deletes the newly created Auth user and preserves the error', async () => {
  const originalError = { code: 'XX001', message: 'synthetic database failure' };
  const { client, calls } = makeClient({ rpcResult: { data: null, error: originalError } });

  await assert.rejects(persist(client), error => error === originalError);
  assert.deepEqual(calls.deleted, [authUserId]);
});

test('a thrown RPC persistence error deletes the newly created Auth user and preserves the error', async () => {
  const originalError = new Error('synthetic network failure');
  const { client, calls } = makeClient({ rpcThrows: originalError });

  await assert.rejects(persist(client), error => error === originalError);
  assert.deepEqual(calls.deleted, [authUserId]);
});

test('unique violations map to 409 whether returned or thrown by the RPC', async t => {
  for (const mode of ['returned', 'thrown']) {
    await t.test(mode, async () => {
      const uniqueError = { code: '23505', message: 'synthetic duplicate' };
      const options = mode === 'returned'
        ? { rpcResult: { data: null, error: uniqueError } }
        : { rpcThrows: uniqueError };
      const { client, calls } = makeClient(options);

      await assert.rejects(persist(client), error => error === uniqueError);
      assert.equal(duplicateRegistrationResponse(uniqueError)?.status, 409);
      assert.deepEqual(calls.deleted, [authUserId]);
    });
  }
});

test('a failed Auth cleanup does not replace the original persistence error', async t => {
  const originalError = { code: 'XX002', message: 'synthetic persistence failure' };
  for (const mode of ['returned', 'thrown']) {
    await t.test(mode, async () => {
      const cleanupError = { code: 'CLEANUP_FAILED', message: 'synthetic cleanup failure' };
      const { client, calls } = makeClient({
        rpcResult: { data: null, error: originalError },
        deleteResult: mode === 'returned' ? { error: cleanupError } : { error: null },
        deleteThrows: mode === 'thrown' ? cleanupError : undefined,
      });
      const reported = [];

      await assert.rejects(persist(client, {
        onCleanupError: error => {
          reported.push(error);
          throw new Error('synthetic logger failure');
        },
      }), error => error === originalError);
      assert.deepEqual(calls.deleted, [authUserId]);
      assert.deepEqual(reported, [cleanupError]);
    });
  }
});

test('cleanup logging emits only an error code, never raw error fields or synthetic credentials', () => {
  const captured = [];
  const sensitiveError = {
    code: 'CLEANUP_FAILED',
    message: `raw error containing ${profile.passcode}`,
    passcode: profile.passcode,
    email: profile.email,
  };

  logSafeCleanupError(sensitiveError, (...args) => captured.push(args));

  assert.deepEqual(captured, [['register-employee Auth cleanup failed:', 'CLEANUP_FAILED']]);
  assert.doesNotMatch(JSON.stringify(captured), /synthetic-only-passcode|synthetic@example\.invalid|raw error/);
});

test('legacy INSERT errors also clean up Auth, while retaining pending status and compatibility-only passcode write', async () => {
  const originalError = { code: 'XX003', message: 'synthetic legacy insert failure' };
  const { client, calls } = makeClient({ insertResult: { data: null, error: originalError } });

  await assert.rejects(persist(client, { legacyProfileSchema: true }), error => error === originalError);
  assert.deepEqual(calls.deleted, [authUserId]);
  assert.equal(calls.inserts[0].table, 'profiles');
  assert.equal(calls.inserts[0].rows[0].status, 'pending');
  assert.equal(calls.inserts[0].rows[0].passcode, profile.passcode);
});

test('a thrown legacy INSERT exception cleans up Auth and preserves the original error', async () => {
  const originalError = new Error('synthetic legacy insert exception');
  const { client, calls } = makeClient({ insertThrows: originalError });

  await assert.rejects(persist(client, { legacyProfileSchema: true }), error => error === originalError);
  assert.deepEqual(calls.deleted, [authUserId]);
  assert.equal(calls.inserts[0].table, 'profiles');
});

test('successful RPC persistence returns the pending profile without deleting Auth', async () => {
  const savedProfile = { id: authUserId, status: 'pending' };
  const { client, calls } = makeClient({ rpcResult: { data: savedProfile, error: null } });

  assert.equal(await persist(client), savedProfile);
  assert.deepEqual(calls.deleted, []);
  assert.equal(calls.rpc[0][0], 'register_pending_profile');
});
