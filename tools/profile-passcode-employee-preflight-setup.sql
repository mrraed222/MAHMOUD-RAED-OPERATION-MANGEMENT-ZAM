-- Test-only minimal schema for exercising the actual hash-migration preflight.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END;
$roles$;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA vault;
CREATE TABLE vault.decrypted_secrets (name text PRIMARY KEY, decrypted_secret text NOT NULL);
INSERT INTO vault.decrypted_secrets(name, decrypted_secret)
VALUES ('zam_profiles_passcode_pepper', encode(extensions.gen_random_bytes(32), 'hex'));
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  passcode text NOT NULL,
  employee_number text,
  status text NOT NULL
);

\if :{?duplicate_case}
INSERT INTO public.profiles(id, passcode, employee_number, status) VALUES
  ('a0000000-0000-4000-8000-000000000001', '1001', 'EMP-DUP', 'active'),
  ('a0000000-0000-4000-8000-000000000002', '1002', ' EMP-DUP ', 'active');
\else
INSERT INTO public.profiles(id, passcode, employee_number, status) VALUES
  ('a0000000-0000-4000-8000-000000000001', '1001', NULL, 'active'),
  ('a0000000-0000-4000-8000-000000000002', '1002', 'EMP-VALID', 'active');
\endif
