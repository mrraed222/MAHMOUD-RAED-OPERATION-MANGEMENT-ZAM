\set ON_ERROR_STOP on

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE zam_daily_summary_reader NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA vault;
CREATE TABLE vault.decrypted_secrets (
  name text PRIMARY KEY,
  decrypted_secret text NOT NULL
);
INSERT INTO vault.decrypted_secrets(name, decrypted_secret)
SELECT 'zam_profiles_passcode_pepper', encode(extensions.gen_random_bytes(32), 'hex')
UNION ALL
SELECT 'zam_login_rate_limit_pepper', encode(extensions.gen_random_bytes(32), 'hex');
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text
LANGUAGE sql STABLE
AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;
GRANT USAGE ON SCHEMA auth TO authenticated, zam_daily_summary_reader;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, zam_daily_summary_reader;

CREATE TABLE public.branches (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  lifecycle_status text
);
INSERT INTO public.branches(id, name, lifecycle_status) VALUES
  ('10000000-0000-0000-0000-000000000001', 'Synthetic branch A', 'operational'),
  ('10000000-0000-0000-0000-000000000002', 'Synthetic branch B', 'operational');

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  full_name text NOT NULL,
  email text,
  role text NOT NULL,
  passcode text NOT NULL UNIQUE,
  branch_id uuid,
  created_at timestamptz DEFAULT now(),
  whatsapp_number text,
  avatar_url text,
  employee_number text,
  status text NOT NULL,
  receives_branch_reports boolean DEFAULT false,
  shift_type text DEFAULT 'Morning',
  passcode_reset_requested boolean DEFAULT false,
  last_sign_in_at timestamptz,
  last_login_at timestamptz
);
CREATE TABLE public.admin_permissions (
  profile_id uuid PRIMARY KEY,
  can_manage_staff boolean DEFAULT false,
  can_manage_templates boolean DEFAULT false,
  can_manage_branches boolean DEFAULT false,
  updated_at timestamptz DEFAULT now()
);

INSERT INTO public.profiles(id, full_name, email, role, passcode, branch_id, employee_number, status, shift_type, passcode_reset_requested, last_login_at) VALUES
  ('00000000-0000-0000-0000-000000000001', 'Synthetic owner', 'owner@example.invalid', 'Owner', '1000', NULL, 'EMP-OWNER-1', 'active', 'Morning', false, '2026-12-08T12:00:00Z'),
  ('00000000-0000-0000-0000-000000000002', 'Synthetic staff', 'staff@example.invalid', 'Barista', '2000', '10000000-0000-0000-0000-000000000001', 'EMP-STAFF-2', 'active', 'Morning', true, NULL),
  ('00000000-0000-0000-0000-000000000003', 'Synthetic pending', 'pending@example.invalid', 'Barista', '3000', '10000000-0000-0000-0000-000000000002', 'EMP-PENDING-3', 'pending', 'Evening', true, NULL),
  ('00000000-0000-0000-0000-000000000004', 'Synthetic manager', 'manager@example.invalid', 'Manager', '4000', '10000000-0000-0000-0000-000000000001', 'EMP-MANAGER-4', 'active', 'Both', true, '2026-12-08T13:00:00Z'),
  ('00000000-0000-0000-0000-000000000005', 'Synthetic other branch', 'other@example.invalid', 'Barista', '5000', '10000000-0000-0000-0000-000000000002', 'EMP-OTHER-5', 'active', 'Evening', false, NULL),
  ('00000000-0000-0000-0000-000000000006', 'Synthetic supervisor', 'supervisor@example.invalid', 'Supervisor', '6000', '10000000-0000-0000-0000-000000000001', 'EMP-SUPERVISOR-6', 'active', 'Evening', false, NULL),
  ('00000000-0000-0000-0000-000000000007', 'Synthetic admin', 'admin@example.invalid', 'Admin', '7007', '10000000-0000-0000-0000-000000000002', 'EMP-ADMIN-7', 'active', 'Both', false, NULL);
INSERT INTO public.admin_permissions(profile_id, can_manage_staff, can_manage_templates, can_manage_branches)
VALUES ('00000000-0000-0000-0000-000000000004', true, true, true);

-- The helper is a test-only stub: this synthetic manager may view branch A, never branch B.
CREATE FUNCTION public.manager_report_branch_in_scope(p_profile_id uuid, p_branch_id uuid, p_legacy_global boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT p_profile_id = '00000000-0000-0000-0000-000000000004'::uuid
          AND p_branch_id = '10000000-0000-0000-0000-000000000001'::uuid $$;

CREATE FUNCTION public.current_user_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT p.role FROM public.profiles AS p WHERE p.id = auth.uid() $$;
CREATE FUNCTION public.current_user_branch_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT p.branch_id FROM public.profiles AS p WHERE p.id = auth.uid() $$;
CREATE FUNCTION public.has_admin_permission(p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE p_permission
    WHEN 'staff' THEN coalesce(ap.can_manage_staff, false)
    WHEN 'templates' THEN coalesce(ap.can_manage_templates, false)
    WHEN 'branches' THEN coalesce(ap.can_manage_branches, false)
    ELSE false
  END
  FROM public.admin_permissions AS ap
  WHERE ap.profile_id = auth.uid()
$$;

-- Reproduce the production guard that still references NEW.passcode before migration.
CREATE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
BEGIN
  IF auth.role() = 'service_role'
     OR public.current_user_role() = 'Owner'
     OR public.has_admin_permission('staff') THEN
    RETURN NEW;
  END IF;
  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.passcode_reset_requested IS DISTINCT FROM OLD.passcode_reset_requested
     OR NEW.passcode IS DISTINCT FROM OLD.passcode THEN
    RAISE EXCEPTION 'Profile privilege escalation is not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_prevent_profile_privilege_escalation
BEFORE UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.prevent_profile_privilege_escalation();

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY manager_summary_reader_profile_self ON public.profiles
  AS RESTRICTIVE FOR SELECT TO zam_daily_summary_reader USING (id = (SELECT auth.uid()));
GRANT SELECT (id, role, status) ON public.profiles TO zam_daily_summary_reader;
-- Reproduce the legacy production policies and broad table/column grants that the migrations must remove.
CREATE POLICY "allow all profiles" ON public.profiles FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Owner and Admin read all profiles" ON public.profiles
  FOR SELECT TO authenticated USING (public.current_user_role() = ANY (ARRAY['Owner', 'Admin']::text[]));
CREATE POLICY "Owner can manage all profiles" ON public.profiles
  FOR ALL TO public USING (public.current_user_role() = 'Owner')
  WITH CHECK (public.current_user_role() = 'Owner');
CREATE POLICY "Permitted admin can manage staff" ON public.profiles
  FOR ALL TO public USING (public.has_admin_permission('staff') AND role <> 'Owner')
  WITH CHECK (public.has_admin_permission('staff') AND role <> 'Owner');
CREATE POLICY "Supervisors read own branch profiles only" ON public.profiles
  FOR SELECT TO authenticated USING (
    public.current_user_role() = 'Supervisor'
    AND branch_id = public.current_user_branch_id()
  );
CREATE POLICY "Users can read own profile" ON public.profiles
  FOR SELECT TO public USING (id = (SELECT auth.uid()));
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE TO authenticated USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));
GRANT ALL PRIVILEGES ON TABLE public.profiles TO PUBLIC;
GRANT ALL PRIVILEGES ON TABLE public.profiles TO anon, authenticated;
GRANT SELECT, UPDATE (passcode) ON TABLE public.profiles TO anon, authenticated;

\ir ../supabase/migrations/20261208185438_profiles_passcode_privileges.sql
\ir ../supabase/migrations/20261208185822_remove_legacy_profiles_policies.sql
\ir ../supabase/migrations/20261208221500_login_passcode_rate_limit.sql
\ir ../supabase/migrations/20261208223000_hash_profile_passcodes.sql

DO $acl_assertions$
BEGIN
  IF has_table_privilege('anon', 'public.profiles', 'SELECT') OR
     has_table_privilege('anon', 'public.profiles', 'UPDATE') OR
     has_table_privilege('anon', 'public.profiles', 'DELETE') OR
     has_table_privilege('authenticated', 'public.profiles', 'DELETE') THEN
    RAISE EXCEPTION 'anon or authenticated retained excessive table privileges';
  END IF;
  IF has_table_privilege('anon', 'private.login_rate_limit_attempts', 'SELECT') OR
     has_table_privilege('authenticated', 'private.login_rate_limit_attempts', 'SELECT') OR
     has_table_privilege('service_role', 'private.login_rate_limit_attempts', 'SELECT') OR
     has_table_privilege('service_role', 'private.login_rate_limit_attempts', 'INSERT') OR
     has_table_privilege('anon', 'private.turnstile_token_uses', 'SELECT') OR
     has_table_privilege('authenticated', 'private.turnstile_token_uses', 'SELECT') OR
     has_table_privilege('service_role', 'private.turnstile_token_uses', 'SELECT') OR
     has_table_privilege('service_role', 'private.turnstile_token_uses', 'INSERT') OR
     has_table_privilege('anon', 'private.profile_passcode_write_authorizations', 'SELECT') OR
     has_table_privilege('anon', 'private.profile_passcode_write_authorizations', 'INSERT') OR
     has_table_privilege('anon', 'private.profile_passcode_write_authorizations', 'UPDATE') OR
     has_table_privilege('anon', 'private.profile_passcode_write_authorizations', 'DELETE') OR
     has_table_privilege('authenticated', 'private.profile_passcode_write_authorizations', 'INSERT') OR
     has_table_privilege('authenticated', 'private.profile_passcode_write_authorizations', 'SELECT') OR
     has_table_privilege('authenticated', 'private.profile_passcode_write_authorizations', 'UPDATE') OR
     has_table_privilege('authenticated', 'private.profile_passcode_write_authorizations', 'DELETE') OR
     has_table_privilege('service_role', 'private.profile_passcode_write_authorizations', 'SELECT') OR
     has_table_privilege('service_role', 'private.profile_passcode_write_authorizations', 'INSERT') OR
     has_table_privilege('service_role', 'private.profile_passcode_write_authorizations', 'UPDATE') OR
     has_table_privilege('service_role', 'private.profile_passcode_write_authorizations', 'DELETE') THEN
    RAISE EXCEPTION 'private rate-limit, replay, or passcode authorization state is directly accessible';
  END IF;
  IF has_column_privilege('authenticated', 'public.profiles', 'passcode_hash', 'SELECT') OR
     has_column_privilege('authenticated', 'public.profiles', 'passcode_hash', 'UPDATE') OR
     has_column_privilege('authenticated', 'public.profiles', 'passcode_fingerprint', 'SELECT') OR
     has_column_privilege('authenticated', 'public.profiles', 'passcode_fingerprint', 'UPDATE') OR
     has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'UPDATE') OR
      has_column_privilege('authenticated', 'public.profiles', 'passcode_reset_requested', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_at', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_at', 'UPDATE') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_by', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_by', 'UPDATE') THEN
    RAISE EXCEPTION 'administrative profile columns remain directly accessible';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'passcode'
  ) THEN
    RAISE EXCEPTION 'legacy plaintext passcode column remains after migration';
  END IF;
  IF has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE') OR
     has_column_privilege('authenticated', 'public.profiles', 'status', 'UPDATE') OR
     has_column_privilege('authenticated', 'public.profiles', 'branch_id', 'UPDATE') OR
     has_column_privilege('authenticated', 'public.profiles', 'shift_type', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated retained administrative update privileges';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.profiles', 'id', 'SELECT') OR
     NOT has_column_privilege('authenticated', 'public.profiles', 'email', 'UPDATE') THEN
    RAISE EXCEPTION 'safe self-service profile privileges were not granted';
  END IF;
  IF has_function_privilege('anon', 'public.owner_get_staff_profiles()', 'EXECUTE') OR
     NOT has_function_privilege('authenticated', 'public.owner_get_staff_profiles()', 'EXECUTE') OR
     has_function_privilege('authenticated', 'public.profiles_passcode_exists(text)', 'EXECUTE') OR
     has_function_privilege('authenticated', 'public.login_with_employee_passcode(text,text)', 'EXECUTE') OR
     has_function_privilege('authenticated', 'public.register_pending_profile(uuid,text,text,text,text,text,text,uuid,text)', 'EXECUTE') OR
     has_function_privilege('anon', 'public.login_with_employee_passcode(text,text)', 'EXECUTE') OR
     has_function_privilege('authenticated', 'public.login_with_employee_passcode(text,text)', 'EXECUTE') OR
     NOT has_function_privilege('service_role', 'public.profiles_passcode_exists(text)', 'EXECUTE') OR
     NOT has_function_privilege('service_role', 'public.login_with_employee_passcode(text,text)', 'EXECUTE') OR
     NOT has_function_privilege('service_role', 'public.register_pending_profile(uuid,text,text,text,text,text,text,uuid,text)', 'EXECUTE') OR
     has_function_privilege('anon', 'public.consume_turnstile_token(text)', 'EXECUTE') OR
     has_function_privilege('authenticated', 'public.consume_turnstile_token(text)', 'EXECUTE') OR
     NOT has_function_privilege('service_role', 'public.consume_turnstile_token(text)', 'EXECUTE') OR
     has_function_privilege('anon', 'public.get_staff_directory()', 'EXECUTE') OR
     NOT has_function_privilege('authenticated', 'public.get_staff_directory()', 'EXECUTE') OR
      has_function_privilege('anon', 'public.get_branch_staff_directory(uuid,uuid[])', 'EXECUTE') OR
      NOT has_function_privilege('authenticated', 'public.get_branch_staff_directory(uuid,uuid[])', 'EXECUTE') OR
      has_function_privilege('anon', 'public.get_task_notification_emails()', 'EXECUTE') OR
      NOT has_function_privilege('authenticated', 'public.get_task_notification_emails()', 'EXECUTE') THEN
    RAISE EXCEPTION 'profile RPC grants are incorrect';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='profiles' AND policyname='allow all profiles') THEN
    RAISE EXCEPTION 'the broad allow-all profiles policy remains';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='profiles'
      AND policyname IN (
        'Owner and Admin read all profiles',
        'Owner can manage all profiles',
        'Permitted admin can manage staff',
        'Supervisors read own branch profiles only',
        'Users can read own profile',
        'Users can update own profile'
      )
  ) THEN
    RAISE EXCEPTION 'a legacy broad or duplicate profiles policy remains';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='profiles') <> 3 THEN
    RAISE EXCEPTION 'expected self policies plus the dedicated summary-reader restrictive policy';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='profiles' AND policyname='manager_summary_reader_profile_self' AND permissive='RESTRICTIVE') THEN
    RAISE EXCEPTION 'dedicated summary-reader restrictive policy was not preserved';
  END IF;
  RAISE NOTICE 'PASS legacy broad profile policy and table grants removed';
  RAISE NOTICE 'PASS administrative profile columns are not directly client-readable or writable';
  RAISE NOTICE 'PASS authenticated RPC grants are explicit and anon has no profile RPC access';
  RAISE NOTICE 'PASS dedicated summary-reader restrictive policy is preserved';
END;
$acl_assertions$;

BEGIN;
SET LOCAL ROLE service_role;
DO $turnstile_replay_once_assertions$
DECLARE v_first boolean; v_second boolean;
BEGIN
  SELECT public.consume_turnstile_token(repeat('a', 64)) INTO v_first;
  SELECT public.consume_turnstile_token(repeat('a', 64)) INTO v_second;
  IF NOT v_first OR v_second THEN
    RAISE EXCEPTION 'service role could not reserve a Turnstile fingerprint exactly once';
  END IF;
END;
$turnstile_replay_once_assertions$;
RESET ROLE;
UPDATE private.turnstile_token_uses
SET expires_at = clock_timestamp() - interval '1 second'
WHERE token_fingerprint = repeat('a', 64);
DO $turnstile_expiry_assertion$
BEGIN
  IF NOT public.consume_turnstile_token(repeat('a', 64)) THEN
    RAISE EXCEPTION 'an expired Turnstile reservation was not reusable';
  END IF;
END;
$turnstile_expiry_assertion$;
COMMIT;

-- Widen column grants only inside this disposable transaction to prove the guard
-- itself rejects credential/reset-flag writes without a private authorization row.
BEGIN;
GRANT UPDATE (passcode_hash, passcode_fingerprint, passcode_reset_requested)
  ON TABLE public.profiles TO authenticated;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
DO $trigger_blocks_spoofed_guc_and_direct_credential_writes$
BEGIN
  -- Custom GUCs can be set by a session; this forged value must not authorize writes.
  PERFORM pg_catalog.set_config('zam.profile_passcode_update_rpc', 'on', true);
  BEGIN
    UPDATE public.profiles
    SET passcode_hash='$2b$12$synthetic-direct-write', passcode_fingerprint=repeat('f', 64)
    WHERE id=auth.uid();
    RAISE EXCEPTION 'trigger allowed a direct self passcode hash/fingerprint change';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.profiles SET passcode_reset_requested=false WHERE id=auth.uid();
    RAISE EXCEPTION 'trigger allowed a direct passcode reset flag change';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$trigger_blocks_spoofed_guc_and_direct_credential_writes$;
RESET ROLE;
REVOKE UPDATE (passcode_hash, passcode_fingerprint, passcode_reset_requested)
  ON TABLE public.profiles FROM authenticated;
COMMIT;
DO $passcode_write_authorization_cleanup$
BEGIN
  IF EXISTS (SELECT 1 FROM private.profile_passcode_write_authorizations) THEN
    RAISE EXCEPTION 'a private passcode authorization row remained after its RPC transaction';
  END IF;
END;
$passcode_write_authorization_cleanup$;

DO $backfill_assertions$
DECLARE v_hash_a text; v_hash_b text;
BEGIN
  IF (SELECT count(*) FROM public.profiles WHERE passcode_hash IS NOT NULL AND passcode_fingerprint IS NOT NULL) <> 7 THEN
    RAISE EXCEPTION 'legacy profile credential backfill did not cover every synthetic profile';
  END IF;
  IF NOT (SELECT passcode_reset_requested FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'backfill did not preserve the pending reset request';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.login_with_employee_passcode('EMP-PENDING-3', '3000') AS matched
    WHERE matched.allowed AND matched.authenticated
      AND matched.profile->>'id'='00000000-0000-0000-0000-000000000003'
      AND matched.profile->>'status'='pending'
  ) THEN
    RAISE EXCEPTION 'backfilled pending synthetic profile cannot be found by the login verifier';
  END IF;
  IF NOT public.profiles_passcode_exists('2000')
     OR NOT public.profiles_passcode_exists('٢٠٠٠')
     OR public.profiles_passcode_exists('9999') THEN
    RAISE EXCEPTION 'backfilled passcode uniqueness lookup returned an incorrect result';
  END IF;
  v_hash_a := private.profile_passcode_hash('2000');
  v_hash_b := private.profile_passcode_hash('2000');
  IF v_hash_a = v_hash_b THEN
    RAISE EXCEPTION 'passcode hash helper did not generate a fresh salt';
  END IF;
  RAISE NOTICE 'PASS synthetic backfill, pending status, reset flag, normalized lookup and fresh salts verified';
END;
$backfill_assertions$;

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
DO $staff_assertions$
DECLARE v_count integer; v_rows integer;
BEGIN
  SELECT count(id) INTO v_count FROM public.profiles;
  IF v_count <> 1 THEN RAISE EXCEPTION 'self RLS should expose one row, got %', v_count; END IF;
  SELECT count(email) INTO v_count FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000004';
  IF v_count <> 0 THEN RAISE EXCEPTION 'staff read another profile through direct table access'; END IF;
  UPDATE public.profiles SET email='updated-staff@example.invalid' WHERE id=auth.uid();
  UPDATE public.profiles SET email='stolen@example.invalid' WHERE id='00000000-0000-0000-0000-000000000004';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'self RLS allowed a direct update to another profile'; END IF;
  BEGIN
    PERFORM profile.passcode_hash FROM public.profiles AS profile WHERE profile.id = auth.uid();
    RAISE EXCEPTION 'direct passcode hash read unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM profile.passcode_fingerprint FROM public.profiles AS profile WHERE profile.id = auth.uid();
    RAISE EXCEPTION 'direct passcode fingerprint read unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.profiles SET passcode_hash='$2b$12$synthetic-direct-write' WHERE id=auth.uid();
    RAISE EXCEPTION 'direct passcode hash write unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.profiles SET passcode_reset_requested=false WHERE id=auth.uid();
    RAISE EXCEPTION 'direct passcode reset flag write unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.profiles SET role='Owner' WHERE id=auth.uid();
    RAISE EXCEPTION 'direct role update unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.owner_get_staff_profiles();
    RAISE EXCEPTION 'non-owner profile listing RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.get_staff_directory();
    RAISE EXCEPTION 'unprivileged staff directory RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.get_task_notification_emails();
    RAISE EXCEPTION 'employee unexpectedly read task notification email recipients';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM public.change_own_passcode('7000');
  RAISE NOTICE 'PASS synthetic employee with a pending reset clears it only through the own-passcode RPC';
END;
$staff_assertions$;
COMMIT;
DO $self_passcode_authorization_cleanup$
BEGIN
  IF EXISTS (SELECT 1 FROM private.profile_passcode_write_authorizations) THEN
    RAISE EXCEPTION 'the own-passcode RPC left a private authorization row after commit';
  END IF;
END;
$self_passcode_authorization_cleanup$;

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000004';
DO $manager_assertions$
DECLARE v_count integer; v_rows integer;
BEGIN
  SELECT count(*) INTO v_count FROM public.profiles;
  IF v_count <> 1 THEN RAISE EXCEPTION 'manager direct table access must expose only its own profile, got % rows', v_count; END IF;
  UPDATE public.profiles SET email='manager-direct-cross-branch@example.invalid'
  WHERE id='00000000-0000-0000-0000-000000000005';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'manager direct table access updated an out-of-scope profile'; END IF;
  SELECT count(*) INTO v_count FROM public.get_staff_directory();
  IF v_count <> 3 THEN RAISE EXCEPTION 'manager directory should contain three non-pending branch A profiles, got %', v_count; END IF;
  SELECT count(*) INTO v_count FROM public.get_staff_for_templates();
  IF v_count <> 3 THEN RAISE EXCEPTION 'manager template directory should contain three active branch A profiles, got %', v_count; END IF;
  SELECT count(*) INTO v_count FROM public.get_branch_staff_directory('10000000-0000-0000-0000-000000000001', NULL);
  IF v_count <> 3 THEN RAISE EXCEPTION 'manager branch directory should contain branch A profiles, got %', v_count; END IF;
  BEGIN
    PERFORM public.get_branch_staff_directory('10000000-0000-0000-0000-000000000002', NULL);
    RAISE EXCEPTION 'manager read of out-of-scope branch unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_update_profile_fields('00000000-0000-0000-0000-000000000003','Supervisor',NULL,'Evening','active',false,NULL);
    RAISE EXCEPTION 'non-owner profile management RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_change_profile_passcode('00000000-0000-0000-0000-000000000003','8000');
    RAISE EXCEPTION 'non-owner passcode RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.get_task_notification_emails();
    RAISE EXCEPTION 'Manager unexpectedly read task notification email recipients';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM public.update_staff_contact('00000000-0000-0000-0000-000000000002','Synthetic staff edited','updated-staff@example.invalid','',NULL);
  BEGIN
    PERFORM public.update_staff_contact('00000000-0000-0000-0000-000000000005','Synthetic out-of-scope','other@example.invalid','',NULL);
    RAISE EXCEPTION 'manager modified an out-of-scope profile';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'PASS synthetic manager directory and contact update are limited to assigned branch scope';
END;
$manager_assertions$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000006';
DO $supervisor_assertions$
DECLARE v_count integer;
BEGIN
  SELECT count(*) INTO v_count FROM public.profiles;
  IF v_count <> 1 THEN RAISE EXCEPTION 'supervisor direct table access must expose only its own profile, got % rows', v_count; END IF;
  SELECT count(*) INTO v_count FROM public.get_branch_staff_directory('10000000-0000-0000-0000-000000000001', NULL);
  IF v_count <> 3 THEN RAISE EXCEPTION 'supervisor should see only own branch directory'; END IF;
  BEGIN
    PERFORM public.get_branch_staff_directory('10000000-0000-0000-0000-000000000002', NULL);
    RAISE EXCEPTION 'supervisor read of another branch unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'PASS synthetic supervisor branch directory is confined to primary branch';
END;
$supervisor_assertions$;
COMMIT;

BEGIN;
SET LOCAL ROLE zam_daily_summary_reader;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000004';
DO $summary_reader_assertions$
DECLARE v_count integer; v_role text;
BEGIN
  SELECT count(id), max(role) INTO v_count, v_role FROM public.profiles;
  IF v_count <> 1 OR v_role <> 'Manager' THEN
    RAISE EXCEPTION 'summary reader must read only its own id/role/status columns';
  END IF;
  RAISE NOTICE 'PASS dedicated summary reader retains access to its own profile only';
END;
$summary_reader_assertions$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
DO $registration_identity_gate$
BEGIN
  BEGIN
    PERFORM public.admin_update_profile_fields('00000000-0000-0000-0000-000000000003','Supervisor','10000000-0000-0000-0000-000000000002','Evening','active',true,NULL,false);
    RAISE EXCEPTION 'pending registration activated without identity confirmation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$registration_identity_gate$;
SELECT public.admin_update_profile_fields('00000000-0000-0000-0000-000000000003','Supervisor','10000000-0000-0000-0000-000000000002','Evening','active',true,NULL,true);
DO $reset_flag_preserved$
DECLARE v_reset_requested boolean;
BEGIN
  SELECT staff.passcode_reset_requested INTO v_reset_requested
  FROM public.owner_get_staff_profiles() AS staff
  WHERE staff.id='00000000-0000-0000-0000-000000000003';
  IF NOT v_reset_requested THEN
    RAISE EXCEPTION 'field update without a new passcode unexpectedly cleared the reset request';
  END IF;
END;
$reset_flag_preserved$;
SELECT public.admin_change_profile_passcode('00000000-0000-0000-0000-000000000003','8000');
DO $owner_assertions$
DECLARE v_count integer; v_rows integer;
BEGIN
  SELECT count(*) INTO v_count FROM public.profiles;
  IF v_count <> 1 THEN RAISE EXCEPTION 'owner direct table access must expose only its own profile, got % rows', v_count; END IF;
  UPDATE public.profiles SET email='owner-direct-cross-profile@example.invalid'
  WHERE id='00000000-0000-0000-0000-000000000005';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'owner direct table access updated another profile'; END IF;
  SELECT count(*) INTO v_count FROM public.owner_get_staff_profiles();
  IF v_count <> 7 THEN RAISE EXCEPTION 'owner profile RPC should include all synthetic profiles'; END IF;
  PERFORM public.owner_get_staff_stats();
  SELECT count(*) INTO v_count FROM public.get_task_notification_emails();
  IF v_count <> 2 THEN RAISE EXCEPTION 'active owner should see only the two synthetic Owner/Admin recipients'; END IF;
  BEGIN
    PERFORM public.admin_update_profile_fields('00000000-0000-0000-0000-000000000001','Barista',NULL,'Morning','active',false,NULL);
    RAISE EXCEPTION 'owner self-demotion unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_change_profile_passcode('00000000-0000-0000-0000-000000000003','7000');
    RAISE EXCEPTION 'owner duplicate passcode change unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'PASS active synthetic owner can use owner-only profile and statistics RPCs';
END;
$owner_assertions$;
COMMIT;

BEGIN;
SET LOCAL ROLE service_role;
DO $registration_and_unique_assertions$
DECLARE v_profile jsonb;
BEGIN
  v_profile := public.register_pending_profile(
    '00000000-0000-0000-0000-000000000008', 'Synthetic registered pending',
    'SYNTH-PENDING-8', 'pending-hash@example.invalid', NULL, '9000', 'Barista',
    '10000000-0000-0000-0000-000000000001', NULL
  );
  IF v_profile->>'status' <> 'pending' OR v_profile ? 'passcode_hash' OR v_profile ? 'passcode_fingerprint' THEN
    RAISE EXCEPTION 'registration did not return a pending profile with a safe field allowlist';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.login_with_employee_passcode('SYNTH-PENDING-8', '9000') AS matched
    WHERE matched.allowed AND matched.authenticated
      AND matched.profile->>'id'='00000000-0000-0000-0000-000000000008'
      AND matched.profile->>'status'='pending'
  ) THEN
    RAISE EXCEPTION 'new pending registration is not verifiable by the login lookup';
  END IF;
  BEGIN
    PERFORM public.register_pending_profile(
      '00000000-0000-0000-0000-000000000009', 'Synthetic duplicate pending',
      'SYNTH-PENDING-9', 'duplicate-hash@example.invalid', NULL, '7000', 'Barista',
      '10000000-0000-0000-0000-000000000001', NULL
    );
    RAISE EXCEPTION 'duplicate passcode was accepted during registration';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'PASS synthetic pending registration is hashed, safe to return, and protected by unique fingerprint';
END;
$registration_and_unique_assertions$;
COMMIT;

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000007';
DO $admin_email_assertions$
DECLARE v_count integer; v_rows integer;
BEGIN
  SELECT count(*) INTO v_count FROM public.profiles;
  IF v_count <> 1 THEN RAISE EXCEPTION 'admin direct table access must expose only its own profile, got % rows', v_count; END IF;
  UPDATE public.profiles SET email='admin-direct-cross-profile@example.invalid'
  WHERE id='00000000-0000-0000-0000-000000000005';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'admin direct table access updated another profile'; END IF;
  SELECT count(*) INTO v_count FROM public.get_task_notification_emails();
  IF v_count <> 2 THEN RAISE EXCEPTION 'active Admin should see only the two synthetic Owner/Admin recipients'; END IF;
  RAISE NOTICE 'PASS only active Owner and Admin can obtain task notification recipients';
END;
$admin_email_assertions$;
COMMIT;

DO $rate_limit_window_setup$
DECLARE v_pepper text; v_key text;
BEGIN
  SELECT decrypted_secret INTO v_pepper FROM vault.decrypted_secrets
  WHERE name = 'zam_login_rate_limit_pepper';
  v_key := encode(extensions.hmac(convert_to('EMP-MANAGER-4', 'UTF8'), convert_to(v_pepper, 'UTF8'), 'sha256'), 'hex');
  INSERT INTO private.login_rate_limit_attempts (employee_fingerprint, attempted_at)
  SELECT v_key, clock_timestamp() - interval '30 minutes' - (attempt_number * interval '1 second')
  FROM generate_series(1, 19) AS attempt_number;
END;
$rate_limit_window_setup$;

BEGIN;
DO $rate_limit_assertions$
DECLARE
  v_allowed boolean;
  v_authenticated boolean;
  v_retry integer;
  v_profile jsonb;
  v_before bigint;
  v_after bigint;
  i integer;
BEGIN
  -- Correct credentials do not consume any part of the failure budget.
  SELECT count(*) INTO v_before FROM private.login_rate_limit_attempts
  WHERE employee_fingerprint = encode(extensions.hmac(convert_to('EMP-MANAGER-4', 'UTF8'),
    convert_to((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='zam_login_rate_limit_pepper'), 'UTF8'), 'sha256'), 'hex');
  SELECT result.allowed, result.authenticated, result.profile
  INTO v_allowed, v_authenticated, v_profile
  FROM public.login_with_employee_passcode('EMP-MANAGER-4', '4000') AS result;
  SELECT count(*) INTO v_after FROM private.login_rate_limit_attempts
  WHERE employee_fingerprint = encode(extensions.hmac(convert_to('EMP-MANAGER-4', 'UTF8'),
    convert_to((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='zam_login_rate_limit_pepper'), 'UTF8'), 'sha256'), 'hex');
  IF NOT v_allowed OR NOT v_authenticated OR v_profile->>'id' <> '00000000-0000-0000-0000-000000000004' OR v_after <> v_before THEN
    RAISE EXCEPTION 'a successful login was rejected or consumed a failure event';
  END IF;

  -- The first five wrong codes are counted; the sixth is denied atomically.
  FOR i IN 1..5 LOOP
    SELECT result.allowed, result.authenticated, result.retry_after_seconds INTO v_allowed, v_authenticated, v_retry
    FROM public.login_with_employee_passcode('EMP-OTHER-5', 'wrong-' || i) AS result;
    IF NOT v_allowed OR v_authenticated OR v_retry <> 0 THEN
      RAISE EXCEPTION 'a synthetic wrong passcode within the five-failure allowance was rejected';
    END IF;
  END LOOP;
  SELECT result.allowed, result.authenticated, result.retry_after_seconds INTO v_allowed, v_authenticated, v_retry
  FROM public.login_with_employee_passcode('EMP-OTHER-5', 'wrong-sixth') AS result;
  IF v_allowed OR v_authenticated OR v_retry < 1 OR v_retry > 900 THEN
    RAISE EXCEPTION 'the sixth short-window wrong passcode was not denied with a bounded retry delay';
  END IF;

  -- Nineteen old (outside 15 minutes, inside 24 hours) failures plus one new
  -- wrong code consume the 20-failure daily budget; the next is denied.
  SELECT result.allowed, result.authenticated, result.retry_after_seconds INTO v_allowed, v_authenticated, v_retry
  FROM public.login_with_employee_passcode('EMP-MANAGER-4', 'wrong-twentieth') AS result;
  IF NOT v_allowed OR v_authenticated OR v_retry <> 0 THEN
    RAISE EXCEPTION 'the twentieth 24-hour failure was not accepted and recorded';
  END IF;
  SELECT result.allowed, result.authenticated, result.retry_after_seconds INTO v_allowed, v_authenticated, v_retry
  FROM public.login_with_employee_passcode('EMP-MANAGER-4', 'wrong-twenty-first') AS result;
  IF v_allowed OR v_authenticated OR v_retry < 1 OR v_retry > 86400 THEN
    RAISE EXCEPTION 'the 21st 24-hour wrong passcode was not denied with a bounded retry delay';
  END IF;

  -- A malformed-length code is still a failed attempt for a known employee.
  SELECT result.allowed, result.authenticated INTO v_allowed, v_authenticated
  FROM public.login_with_employee_passcode('EMP-ADMIN-7', '') AS result;
  IF NOT v_allowed OR v_authenticated OR NOT EXISTS (
    SELECT 1 FROM private.login_rate_limit_attempts AS event
    WHERE event.employee_fingerprint = encode(extensions.hmac(convert_to('EMP-ADMIN-7', 'UTF8'),
      convert_to((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='zam_login_rate_limit_pepper'), 'UTF8'), 'sha256'), 'hex')
      AND event.attempted_at > clock_timestamp() - interval '15 minutes'
  ) THEN
    RAISE EXCEPTION 'a malformed-length wrong passcode was not counted for a known employee';
  END IF;

  SELECT count(*) INTO v_before FROM private.login_rate_limit_attempts;
  SELECT result.allowed, result.authenticated INTO v_allowed, v_authenticated
  FROM public.login_with_employee_passcode('UNKNOWN-SYNTHETIC-EMP', '9999') AS result;
  SELECT count(*) INTO v_after FROM private.login_rate_limit_attempts;
  IF NOT v_allowed OR v_authenticated OR v_before <> v_after THEN
    RAISE EXCEPTION 'an unknown employee identifier created a stored failure event';
  END IF;

  RAISE NOTICE 'PASS successful login is free; known wrong codes count; 5/15-minute and 20/24-hour caps are enforced; unknown IDs create no events';
END;
$rate_limit_assertions$;
COMMIT;

DO $rate_limit_privacy_assertions$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'private' AND table_name = 'login_rate_limit_attempts'
      AND column_name IN ('employee_number', 'passcode', 'email', 'profile_id', 'employee_id', 'full_name')
  ) THEN
    RAISE EXCEPTION 'rate-limit state contains raw employee or credential data columns';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'private' AND table_name = 'turnstile_token_uses'
      AND column_name IN ('token', 'raw_token', 'response', 'turnstile_token')
  ) THEN
    RAISE EXCEPTION 'Turnstile replay state contains a raw-token data column';
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.login_rate_limit_attempts
    WHERE employee_fingerprint !~ '^[0-9a-f]{64}$'
  ) THEN
    RAISE EXCEPTION 'rate-limit account key is not stored as a keyed SHA-256 fingerprint';
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.turnstile_token_uses
    WHERE token_fingerprint !~ '^[0-9a-f]{64}$'
  ) THEN
    RAISE EXCEPTION 'Turnstile replay state contains a malformed fingerprint';
  END IF;
  RAISE NOTICE 'PASS rate-limit state stores only keyed employee fingerprints and timestamps, never raw employee numbers or passcodes';
  RAISE NOTICE 'PASS Turnstile replay state stores only HMAC fingerprints and expirations, never raw challenge tokens';
END;
$rate_limit_privacy_assertions$;

DO $final_assertions$
DECLARE v_target public.profiles%ROWTYPE; v_staff public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_target FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000003';
  SELECT * INTO v_staff FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000002';
  IF v_target.role <> 'Supervisor' OR v_target.status <> 'active' OR NOT v_target.receives_branch_reports
     OR v_target.passcode_reset_requested THEN
    RAISE EXCEPTION 'owner RPC did not apply expected synthetic target fields';
  END IF;
  IF v_target.registration_identity_reviewed_at IS NULL OR
     v_target.registration_identity_reviewed_by <> '00000000-0000-0000-0000-000000000001'::uuid THEN
    RAISE EXCEPTION 'owner RPC did not record the synthetic registration identity review';
  END IF;
  IF v_staff.full_name <> 'Synthetic staff edited' OR v_staff.email <> 'updated-staff@example.invalid'
     OR v_staff.passcode_reset_requested THEN
    RAISE EXCEPTION 'self-service or authorized contact updates were not retained';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE passcode_hash NOT LIKE '$2%') THEN
    RAISE EXCEPTION 'one or more stored synthetic passcode hashes are not bcrypt hashes';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.login_with_employee_passcode('EMP-PENDING-3', '8000') AS matched
    WHERE matched.allowed AND matched.authenticated
      AND matched.profile->>'id'='00000000-0000-0000-0000-000000000003'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.login_with_employee_passcode('EMP-STAFF-2', '7000') AS matched
    WHERE matched.allowed AND matched.authenticated
      AND matched.profile->>'id'='00000000-0000-0000-0000-000000000002'
  ) THEN
    RAISE EXCEPTION 'authorized admin/self passcode change did not preserve login verification';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.login_with_employee_passcode('SYNTH-PENDING-8', '9000') AS matched
    WHERE matched.allowed AND matched.authenticated
      AND matched.profile->>'id'='00000000-0000-0000-0000-000000000008'
      AND matched.profile->>'status'='pending'
  ) THEN
    RAISE EXCEPTION 'pending registration unexpectedly became active';
  END IF;
  IF (SELECT count(*) FROM public.profiles WHERE passcode_fingerprint IN (
        SELECT passcode_fingerprint FROM public.profiles GROUP BY passcode_fingerprint HAVING count(*) > 1
      )) <> 0 THEN
    RAISE EXCEPTION 'unique fingerprints were not preserved after attempted duplicate change';
  END IF;
  IF (SELECT email FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000004') <> 'manager@example.invalid' THEN
    RAISE EXCEPTION 'out-of-scope direct update changed manager email';
  END IF;
  RAISE NOTICE 'PASS synthetic role, status, reporting and passcode states verified; contact and branch-scope states verified';
END;
$final_assertions$;
