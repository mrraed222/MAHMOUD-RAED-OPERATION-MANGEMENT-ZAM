import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

const migration = await read('../supabase/migrations/20261208223000_hash_profile_passcodes.sql');
const rateLimitMigration = await read('../supabase/migrations/20261208221500_login_passcode_rate_limit.sql');
const login = await read('../supabase/functions/login-with-passcode/index.ts');
const rateLimit = await read('../supabase/functions/login-with-passcode/rate-limit.mjs');
const turnstile = await read('../supabase/functions/login-with-passcode/turnstile.mjs');
const profileStatus = await read('../supabase/functions/login-with-passcode/profile-status.mjs');
const turnstileReplay = await read('../supabase/functions/login-with-passcode/turnstile-token-replay.mjs');
const loginHtml = await read('../index.html');
const api = await read('../assets/supabase-config.js');
const registration = await read('../supabase/functions/register-employee/index.ts');
const registrationValidation = await read('../supabase/functions/register-employee/validation.mjs');
const registrationPersistence = await read('../supabase/functions/register-employee/profile-persistence.mjs');
const profileSecurityTest = await read('./profile-passcode-security-rls.sql');
const employeePreflightSetup = await read('./profile-passcode-employee-preflight-setup.sql');
const rateLimitConcurrencyTest = await read('./login-rate-limit-concurrency.sql');
const sameEmployeeTest = await read('./login-rate-limit-same-employee.sql');
const turnstileReplayConcurrencyTest = await read('./turnstile-token-replay-concurrency.sql');
const loadSeed = await read('./login-rate-limit-load-seed.sql');
const rateLimitRunner = await read('./run-profile-passcode-security-rls-test.sh');

test('hash migration requires unique employee numbers and preserves the protected passcode hash contract', () => {
  assert.match(migration, /zam_profiles_passcode_pepper/);
  assert.match(migration, /extensions\.hmac\(/);
  assert.match(migration, /extensions\.crypt\([^;]*extensions\.gen_salt\('bf',\s*12\)/s);
  assert.match(migration, /UNIQUE \(passcode_fingerprint\)/);
  assert.match(migration, /active profile has no valid employee number/);
  assert.match(migration, /employee numbers are duplicated after trimming/);
  assert.match(employeePreflightSetup, /EMP-DUP/);
  assert.match(employeePreflightSetup, /\{\?duplicate_case\}/);
  assert.match(migration, /CREATE UNIQUE INDEX profiles_employee_number_trimmed_uidx/);
  assert.match(migration, /DROP COLUMN passcode/);
  assert.match(migration, /passcode_reset_requested = false/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.prevent_profile_privilege_escalation/);
  assert.match(migration, /CREATE TABLE private\.profile_passcode_write_authorizations/);
  assert.match(migration, /REVOKE ALL ON TABLE private\.profile_passcode_write_authorizations/);
  assert.doesNotMatch(migration, /set_config\('zam\.profile_passcode_update_rpc'/);
  const guardStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation');
  const guardEnd = migration.indexOf('-- Remove the legacy logical storage', guardStart);
  const updatedGuard = migration.slice(guardStart, guardEnd);
  assert.match(updatedGuard, /NEW\.passcode_hash/);
  assert.match(updatedGuard, /NEW\.passcode_fingerprint/);
  assert.match(updatedGuard, /profile_passcode_write_authorizations/);
  assert.doesNotMatch(updatedGuard, /NEW\.passcode\b/i);
});

test('one atomic database RPC verifies employee number plus passcode and records only wrong known credentials', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.login_with_employee_passcode/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /interval '15 minutes'/);
  assert.match(migration, /interval '24 hours'/);
  assert.match(migration, /v_short_failures >= 5/);
  assert.match(migration, /v_long_failures >= 20/);
  assert.match(migration, /Unknown employee numbers|unknown identifiers|Do not persist arbitrary unknown identifiers/i);
  assert.equal((migration.match(/INSERT INTO private\.login_rate_limit_attempts/g) || []).length, 2);
  assert.match(migration, /Successes and unknown employee numbers never consume/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.login_with_employee_passcode\(text, text\) TO service_role/);
  assert.doesNotMatch(migration, /GRANT EXECUTE ON FUNCTION public\.consume_login_attempt_rate_limit/);
  assert.match(rateLimit, /shortWindowSeconds: 15 \* 60/);
  assert.match(rateLimit, /shortMaxFailures: 5/);
  assert.match(rateLimit, /longWindowSeconds: 24 \* 60 \* 60/);
  assert.match(rateLimit, /longMaxFailures: 20/);
  assert.match(rateLimit, /login_with_employee_passcode/);
  assert.match(rateLimitMigration, /CREATE TABLE private\.login_rate_limit_attempts/);
  assert.match(rateLimitMigration, /zam_login_rate_limit_pepper/);
  assert.match(rateLimitMigration, /CREATE TABLE private\.turnstile_token_uses/);
  assert.match(rateLimitMigration, /CREATE OR REPLACE FUNCTION public\.consume_turnstile_token/);
  assert.match(rateLimitMigration, /GRANT EXECUTE ON FUNCTION public\.consume_turnstile_token\(text\) TO service_role/);
  assert.doesNotMatch(rateLimitMigration, /X-Forwarded-For|cf-connecting-ip/i);
  assert.match(profileSecurityTest, /5\/15-minute and 20\/24-hour caps/);
  assert.match(profileSecurityTest, /successful login was rejected or consumed a failure event/);
  assert.match(profileSecurityTest, /unknown employee identifier created a stored failure event/);
});

test('every login request requires server-side Turnstile verification before credential RPC', () => {
  assert.match(login, /verifyTurnstileToken\(values\.turnstile_token/);
  assert.match(login, /TURNSTILE_SECRET_KEY/);
  assert.match(login, /TURNSTILE_ALLOWED_HOSTNAMES/);
  assert.match(login, /TURNSTILE_TOKEN_REPLAY_PEPPER/);
  assert.ok(login.indexOf('reserveTurnstileTokenOnce') < login.indexOf('authenticateWithEmployeePasscode(supabaseAdmin'));
  assert.ok(login.indexOf('verifyTurnstileToken(values.turnstile_token') < login.indexOf('authenticateWithEmployeePasscode(supabaseAdmin'));
  assert.match(login, /authenticateWithEmployeePasscode\(supabaseAdmin, employeeNumber, passcode\)/);
  assert.match(login, /profileLoginRejection\(profile\.status\)/);
  assert.ok(login.indexOf('profileLoginRejection(profile.status)') < login.indexOf('supabaseAdmin.auth.admin.getUserById'));
  assert.match(login, /رقم الموظف أو رمز المرور غير صحيح/);
  assert.doesNotMatch(login, /find_profile_by_passcode|\.eq\('passcode'|\.from\('profiles'\)\s*\n\s*\.select/);
  assert.match(turnstile, /https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/siteverify/);
  assert.match(turnstile, /result\.action !== 'login'/);
  assert.match(turnstile, /expectedHostnames\.includes\(hostname\)/);
  assert.doesNotMatch(turnstile, /remoteip|x-forwarded-for|cf-connecting-ip/i);
  assert.match(turnstileReplay, /HMAC/);
  assert.match(turnstileReplay, /consume_turnstile_token/);
  assert.doesNotMatch(turnstileReplay, /console\.(log|error)|turnstile_token\s*:/i);
  assert.match(login, /Do not log request data, employee numbers, passcodes, hashes, or raw database errors/);
  assert.doesNotMatch(login, /console\.error\(err\)/);
  assert.doesNotMatch(login, /last_sign_in_at/);
});

test('the login page requires a fresh widget token and resets Turnstile after each request', () => {
  assert.match(loginHtml, /data-turnstile-sitekey="0x4[A-Za-z0-9_-]+"/);
  assert.match(loginHtml, /if \(!turnstileSiteKey\)/);
  assert.match(loginHtml, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?render=explicit/);
  assert.match(loginHtml, /action:\s*'login'/);
  assert.match(loginHtml, /'expired-callback'/);
  assert.match(loginHtml, /'error-callback'/);
  assert.match(loginHtml, /resetTurnstile\(\)/);
  assert.match(loginHtml, /ZamAPI\.login\(employeeNumber,\s*passcode,\s*challengeToken\)/);
  assert.match(loginHtml, /id="employee-number-input"/);
  assert.match(loginHtml, /id="turnstile-widget"/);
  assert.match(api, /async login\(employeeNumber, passcode, turnstileToken\)/);
  assert.match(api, /body: \{ employee_number: employeeNumber, passcode, turnstile_token: turnstileToken \}/);
});

test('registration still validates and persists employee numbers through the hash-only database RPC', () => {
  assert.match(registration, /rpc\('profiles_passcode_exists'/);
  assert.match(registration, /persistPendingProfile/);
  assert.match(registration, /duplicateRegistrationResponse/);
  assert.match(registrationValidation, /employeeNumber/);
  assert.match(registrationValidation, /\\u0000-\\u001f/);
  assert.match(registrationPersistence, /rpc\('register_pending_profile'/);
  assert.match(registrationPersistence, /p_employee_number:\s*profile\.employee_number/);
  assert.match(registrationPersistence, /status:\s*'pending'/);
  assert.match(registrationPersistence, /catch\s*\(profileError\)\s*\{\s*await cleanupNewAuthUser\(\)/);
  assert.match(registrationPersistence, /Temporary compatibility for the old schema only/);
  assert.doesNotMatch(registration, /console\.error\(err\)/);
});

test('isolated PostgreSQL suite covers hash backfill, atomic login, ACLs, concurrency and passcode changes', () => {
  assert.match(profileSecurityTest, /20261208223000_hash_profile_passcodes\.sql/);
  assert.match(profileSecurityTest, /synthetic backfill/i);
  assert.match(profileSecurityTest, /register_pending_profile/);
  assert.match(profileSecurityTest, /login_with_employee_passcode\('EMP-PENDING-3', '3000'\)/);
  assert.match(profileSecurityTest, /admin_change_profile_passcode/);
  assert.match(profileSecurityTest, /change_own_passcode/);
  assert.match(profileSecurityTest, /direct passcode hash read unexpectedly succeeded/);
  assert.match(profileSecurityTest, /direct passcode fingerprint read unexpectedly succeeded/);
  assert.match(profileSecurityTest, /Reproduce the production guard that still references NEW\.passcode/);
  assert.match(profileSecurityTest, /trigger_blocks_spoofed_guc_and_direct_credential_writes/);
  assert.match(profileSecurityTest, /set_config\('zam\.profile_passcode_update_rpc', 'on', true\)/);
  assert.match(profileSecurityTest, /profile_passcode_write_authorizations/);
  assert.match(profileSecurityTest, /turnstile_replay_once_assertions/);
  assert.match(profileSecurityTest, /direct passcode hash write unexpectedly succeeded/);
  assert.match(rateLimitConcurrencyTest, /distinct-employees/);
  assert.match(sameEmployeeTest, /same-employee/);
  assert.match(turnstileReplayConcurrencyTest, /turnstile-same-token/);
  assert.match(loadSeed, /LOAD-EMP-/);
  assert.match(loadSeed, /extensions\.crypt\(credential_fingerprints\.passcode_fingerprint/);
  assert.match(rateLimitRunner, /100:100:0/);
  assert.match(rateLimitRunner, /100:5:95/);
  assert.match(rateLimitRunner, /100:1:99/);
  assert.match(rateLimitRunner, /5-failure policy/);
  assert.match(rateLimitRunner, /pgbench/);
});

test('login magic links are restricted to active profiles', async () => {
  const statusTests = await read('./login-with-passcode-profile-status.test.mjs');
  assert.match(profileStatus, /status === 'active'/);
  assert.match(profileStatus, /status === 'pending'/);
  assert.match(profileStatus, /status === 'rejected'/);
  assert.match(statusTests, /suspended/);
  assert.match(statusTests, /only active profiles/i);
});
