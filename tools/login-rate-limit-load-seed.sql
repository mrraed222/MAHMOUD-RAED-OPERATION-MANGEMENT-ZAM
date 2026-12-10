-- Test-only seed for isolated PostgreSQL concurrency checks; all identities are synthetic.
-- A low-cost bcrypt hash is used only for test fixtures, never for production credentials.
WITH synthetic_numbers AS (
  SELECT 'LOAD-EMP-' || employee_number::text AS employee_number
  FROM generate_series(1, 100) AS employee_number
  UNION ALL
  SELECT 'RATE-LIMIT-EMPLOYEE'
), pepper AS (
  SELECT decrypted_secret
  FROM vault.decrypted_secrets
  WHERE name = 'zam_profiles_passcode_pepper'
), credential_fingerprints AS (
  SELECT
    synthetic_numbers.employee_number,
    encode(
      extensions.hmac(
        convert_to('LOAD-PASS-' || synthetic_numbers.employee_number, 'UTF8'),
        convert_to(pepper.decrypted_secret, 'UTF8'),
        'sha256'
      ),
      'hex'
    ) AS passcode_fingerprint
  FROM synthetic_numbers CROSS JOIN pepper
)
INSERT INTO public.profiles (
  id, full_name, role, employee_number, status, passcode_hash, passcode_fingerprint
)
SELECT
  pg_catalog.md5(credential_fingerprints.employee_number)::uuid,
  'Synthetic load-test employee',
  'Barista',
  credential_fingerprints.employee_number,
  'rejected',
  extensions.crypt(credential_fingerprints.passcode_fingerprint, extensions.gen_salt('bf', 4)),
  credential_fingerprints.passcode_fingerprint
FROM credential_fingerprints;
