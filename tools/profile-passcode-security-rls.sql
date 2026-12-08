\set ON_ERROR_STOP on

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE zam_daily_summary_reader NOLOGIN;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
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

INSERT INTO public.profiles(id, full_name, email, role, passcode, branch_id, status, shift_type, passcode_reset_requested, last_login_at) VALUES
  ('00000000-0000-0000-0000-000000000001', 'Synthetic owner', 'owner@example.invalid', 'Owner', '1000', NULL, 'active', 'Morning', false, '2026-12-08T12:00:00Z'),
  ('00000000-0000-0000-0000-000000000002', 'Synthetic staff', 'staff@example.invalid', 'Barista', '2000', '10000000-0000-0000-0000-000000000001', 'active', 'Morning', false, NULL),
  ('00000000-0000-0000-0000-000000000003', 'Synthetic pending', 'pending@example.invalid', 'Barista', '3000', '10000000-0000-0000-0000-000000000002', 'pending', 'Evening', true, NULL),
  ('00000000-0000-0000-0000-000000000004', 'Synthetic manager', 'manager@example.invalid', 'Manager', '4000', '10000000-0000-0000-0000-000000000001', 'active', 'Both', true, '2026-12-08T13:00:00Z'),
  ('00000000-0000-0000-0000-000000000005', 'Synthetic other branch', 'other@example.invalid', 'Barista', '5000', '10000000-0000-0000-0000-000000000002', 'active', 'Evening', false, NULL),
  ('00000000-0000-0000-0000-000000000006', 'Synthetic supervisor', 'supervisor@example.invalid', 'Supervisor', '6000', '10000000-0000-0000-0000-000000000001', 'active', 'Evening', false, NULL),
  ('00000000-0000-0000-0000-000000000007', 'Synthetic admin', 'admin@example.invalid', 'Admin', '7007', '10000000-0000-0000-0000-000000000002', 'active', 'Both', false, NULL);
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

DO $acl_assertions$
BEGIN
  IF has_table_privilege('anon', 'public.profiles', 'SELECT') OR
     has_table_privilege('anon', 'public.profiles', 'UPDATE') OR
     has_table_privilege('anon', 'public.profiles', 'DELETE') OR
     has_table_privilege('authenticated', 'public.profiles', 'DELETE') THEN
    RAISE EXCEPTION 'anon or authenticated retained excessive table privileges';
  END IF;
  IF has_column_privilege('authenticated', 'public.profiles', 'passcode', 'SELECT') OR
     has_column_privilege('authenticated', 'public.profiles', 'passcode', 'UPDATE') OR
     has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'UPDATE') OR
      has_column_privilege('authenticated', 'public.profiles', 'passcode_reset_requested', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_at', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_at', 'UPDATE') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_by', 'SELECT') OR
      has_column_privilege('authenticated', 'public.profiles', 'registration_identity_reviewed_by', 'UPDATE') THEN
    RAISE EXCEPTION 'administrative profile columns remain directly accessible';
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
    PERFORM profile.passcode FROM public.profiles AS profile WHERE profile.id = auth.uid();
    RAISE EXCEPTION 'direct passcode read unexpectedly succeeded';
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
  RAISE NOTICE 'PASS synthetic employee sees and updates only own safe fields; cannot access passcode, admin fields or owner RPCs';
END;
$staff_assertions$;
COMMIT;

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
  RAISE NOTICE 'PASS active synthetic owner can use owner-only profile and statistics RPCs';
END;
$owner_assertions$;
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

DO $final_assertions$
DECLARE v_target public.profiles%ROWTYPE; v_staff public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_target FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000003';
  SELECT * INTO v_staff FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000002';
  IF v_target.role <> 'Supervisor' OR v_target.status <> 'active' OR NOT v_target.receives_branch_reports OR v_target.passcode <> '8000' THEN
    RAISE EXCEPTION 'owner RPC did not apply expected synthetic target fields';
  END IF;
  IF v_target.registration_identity_reviewed_at IS NULL OR
     v_target.registration_identity_reviewed_by <> '00000000-0000-0000-0000-000000000001'::uuid THEN
    RAISE EXCEPTION 'owner RPC did not record the synthetic registration identity review';
  END IF;
  IF v_staff.passcode <> '7000' OR v_staff.full_name <> 'Synthetic staff edited' OR v_staff.email <> 'updated-staff@example.invalid' THEN
    RAISE EXCEPTION 'self-service or authorized contact updates were not retained';
  END IF;
  IF (SELECT email FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000004') <> 'manager@example.invalid' THEN
    RAISE EXCEPTION 'out-of-scope direct update changed manager email';
  END IF;
  RAISE NOTICE 'PASS synthetic role, status, reporting and passcode states verified; contact and branch-scope states verified';
END;
$final_assertions$;
