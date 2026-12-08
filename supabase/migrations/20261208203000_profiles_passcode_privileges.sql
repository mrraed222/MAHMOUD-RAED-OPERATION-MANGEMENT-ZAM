-- Harden profiles access without changing profile data or user assignments.
-- Client table access is self-row only. Staff directories and management operations
-- are served through narrowly authorized SECURITY DEFINER RPCs.
-- Rollback requires restoring the prior policies/grants and would re-expose profile
-- data; it is intentionally not automated.
BEGIN;
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS registration_identity_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS registration_identity_reviewed_by uuid;

DO $revoke_profile_columns$
DECLARE
  v_column text;
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'public.profiles is required for profile hardening';
  END IF;

  FOR v_column IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles'
  LOOP
    EXECUTE format(
      'REVOKE ALL PRIVILEGES (%I) ON TABLE public.profiles FROM PUBLIC, anon, authenticated',
      v_column
    );
  END LOOP;
END;
$revoke_profile_columns$;

REVOKE ALL PRIVILEGES ON TABLE public.profiles FROM PUBLIC, anon, authenticated;

-- A broad legacy profile policy would make column grants insufficient: it permits
-- every authenticated user to read or update every row. Keep client access self-only.
DROP POLICY IF EXISTS "allow all profiles" ON public.profiles;
DROP POLICY IF EXISTS profiles_self_select ON public.profiles;
DROP POLICY IF EXISTS profiles_self_update ON public.profiles;
CREATE POLICY profiles_self_select ON public.profiles
  FOR SELECT TO authenticated, zam_daily_summary_reader USING (id = (SELECT auth.uid()));
CREATE POLICY profiles_self_update ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

-- Self-service fields are available only on the caller's own row under the policies
-- above. Administrative-only fields (including passcode, reset flag and last login)
-- are not direct PostgREST columns.
GRANT SELECT (
  id, full_name, email, role, branch_id, created_at, whatsapp_number,
  avatar_url, employee_number, status, receives_branch_reports, shift_type
) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (
  full_name, email, whatsapp_number, avatar_url
) ON TABLE public.profiles TO authenticated;

CREATE OR REPLACE FUNCTION public.owner_get_staff_profiles()
RETURNS TABLE (
  id uuid,
  full_name text,
  email text,
  employee_number text,
  status text,
  role text,
  branch_id uuid,
  shift_type text,
  avatar_url text,
  whatsapp_number text,
  receives_branch_reports boolean,
  passcode_reset_requested boolean,
  last_login_at timestamptz,
  created_at timestamptz,
  branches jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_role text;
  v_status text;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT p.role, p.status INTO v_role, v_status
  FROM public.profiles AS p WHERE p.id = v_actor_id;
  IF NOT FOUND OR v_role <> 'Owner' OR v_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active system owner may list managed profiles' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT p.id, p.full_name, p.email, p.employee_number, p.status, p.role,
         p.branch_id, p.shift_type, p.avatar_url, p.whatsapp_number,
         p.receives_branch_reports, p.passcode_reset_requested, p.last_login_at,
         p.created_at,
         CASE WHEN b.id IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object('name', b.name) END
  FROM public.profiles AS p
  LEFT JOIN public.branches AS b ON b.id = p.branch_id
  ORDER BY p.full_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_staff_directory()
RETURNS TABLE (
  id uuid,
  full_name text,
  email text,
  employee_number text,
  status text,
  role text,
  branch_id uuid,
  shift_type text,
  avatar_url text,
  whatsapp_number text,
  branches jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_actor_branch_id uuid;
  v_can_manage_staff boolean := false;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT p.role, p.status, p.branch_id
    INTO v_actor_role, v_actor_status, v_actor_branch_id
  FROM public.profiles AS p WHERE p.id = v_actor_id;
  IF NOT FOUND OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'An active profile is required' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(ap.can_manage_staff, false) INTO v_can_manage_staff
  FROM public.admin_permissions AS ap WHERE ap.profile_id = v_actor_id;
  v_can_manage_staff := coalesce(v_can_manage_staff, false);
  IF v_actor_role <> 'Owner' AND NOT v_can_manage_staff THEN
    RAISE EXCEPTION 'Staff management permission is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role NOT IN ('Owner', 'Admin', 'Manager', 'Supervisor', 'Quality', 'Quality Manager') THEN
    RAISE EXCEPTION 'This role cannot open the staff directory' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT p.id, p.full_name, p.email, p.employee_number, p.status, p.role,
         p.branch_id, p.shift_type, p.avatar_url, p.whatsapp_number,
         CASE WHEN b.id IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object('name', b.name) END
  FROM public.profiles AS p
  LEFT JOIN public.branches AS b ON b.id = p.branch_id
  WHERE p.status <> 'pending'
    AND CASE
      WHEN v_actor_role IN ('Owner', 'Admin') THEN true
      WHEN v_actor_role = 'Manager' THEN public.manager_report_branch_in_scope(v_actor_id, p.branch_id, false)
      ELSE p.branch_id IS NOT DISTINCT FROM v_actor_branch_id
    END
  ORDER BY p.full_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_staff_for_templates()
RETURNS TABLE (
  id uuid,
  full_name text,
  employee_number text,
  status text,
  role text,
  branch_id uuid,
  shift_type text,
  avatar_url text,
  branches jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_actor_branch_id uuid;
  v_can_manage_templates boolean := false;
  v_can_manage_branches boolean := false;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT p.role, p.status, p.branch_id
    INTO v_actor_role, v_actor_status, v_actor_branch_id
  FROM public.profiles AS p WHERE p.id = v_actor_id;
  IF NOT FOUND OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'An active profile is required' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(ap.can_manage_templates, false) INTO v_can_manage_templates
  FROM public.admin_permissions AS ap WHERE ap.profile_id = v_actor_id;
  v_can_manage_templates := coalesce(v_can_manage_templates, false);
  SELECT coalesce(ap.can_manage_branches, false) INTO v_can_manage_branches
  FROM public.admin_permissions AS ap WHERE ap.profile_id = v_actor_id;
  v_can_manage_branches := coalesce(v_can_manage_branches, false);
  IF v_actor_role <> 'Owner' AND NOT v_can_manage_templates AND NOT v_can_manage_branches AND v_actor_role <> 'Supervisor' THEN
    RAISE EXCEPTION 'Template management permission is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT p.id, p.full_name, p.employee_number, p.status, p.role, p.branch_id,
         p.shift_type, p.avatar_url,
         CASE WHEN b.id IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object('name', b.name) END
  FROM public.profiles AS p
  LEFT JOIN public.branches AS b ON b.id = p.branch_id
  WHERE p.status = 'active'
    AND CASE
      WHEN v_actor_role IN ('Owner', 'Admin') THEN true
      WHEN v_actor_role = 'Manager' THEN public.manager_report_branch_in_scope(v_actor_id, p.branch_id, false)
      ELSE p.branch_id IS NOT DISTINCT FROM v_actor_branch_id
    END
  ORDER BY p.full_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_branch_staff_directory(
  p_branch_id uuid,
  p_profile_ids uuid[] DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  full_name text,
  role text,
  shift_type text,
  avatar_url text,
  employee_number text,
  status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_actor_branch_id uuid;
  v_allowed boolean := false;
BEGIN
  IF v_actor_id IS NULL OR p_branch_id IS NULL THEN
    RAISE EXCEPTION 'Authentication and branch are required' USING ERRCODE = '42501';
  END IF;
  SELECT p.role, p.status, p.branch_id
    INTO v_actor_role, v_actor_status, v_actor_branch_id
  FROM public.profiles AS p WHERE p.id = v_actor_id;
  IF NOT FOUND OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'An active profile is required' USING ERRCODE = '42501';
  END IF;

  v_allowed := CASE
    WHEN v_actor_role IN ('Owner', 'Admin') THEN true
    WHEN v_actor_role = 'Manager' THEN public.manager_report_branch_in_scope(v_actor_id, p_branch_id, false)
    WHEN v_actor_role = 'Supervisor' THEN p_branch_id = v_actor_branch_id
    ELSE false
  END;
  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Branch staff are outside the caller scope' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT p.id, p.full_name, p.role, p.shift_type, p.avatar_url, p.employee_number, p.status
  FROM public.profiles AS p
  WHERE p.branch_id = p_branch_id
    AND (v_actor_role IN ('Owner', 'Admin') OR p.status <> 'pending')
    AND (p_profile_ids IS NULL OR p.id = ANY(p_profile_ids))
  ORDER BY p.full_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_staff_contact(
  p_profile_id uuid,
  p_full_name text,
  p_email text,
  p_whatsapp_number text,
  p_avatar_url text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_actor_branch_id uuid;
  v_can_manage_staff boolean := false;
  v_target_branch_id uuid;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT p.role, p.status, p.branch_id
    INTO v_actor_role, v_actor_status, v_actor_branch_id
  FROM public.profiles AS p WHERE p.id = v_actor_id;
  IF NOT FOUND OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'An active profile is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role <> 'Owner' THEN
    SELECT coalesce(ap.can_manage_staff, false) INTO v_can_manage_staff
    FROM public.admin_permissions AS ap WHERE ap.profile_id = v_actor_id;
    IF NOT coalesce(v_can_manage_staff, false) OR
       v_actor_role NOT IN ('Admin', 'Manager', 'Supervisor', 'Quality', 'Quality Manager') THEN
      RAISE EXCEPTION 'Staff management permission is required' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT p.branch_id INTO v_target_branch_id
  FROM public.profiles AS p WHERE p.id = p_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002'; END IF;
  IF v_actor_role = 'Manager' AND NOT public.manager_report_branch_in_scope(v_actor_id, v_target_branch_id, false) THEN
    RAISE EXCEPTION 'Target profile is outside the manager branch scope' USING ERRCODE = '42501';
  ELSIF v_actor_role IN ('Supervisor', 'Quality', 'Quality Manager')
        AND v_target_branch_id IS DISTINCT FROM v_actor_branch_id THEN
    RAISE EXCEPTION 'Target profile is outside the caller branch' USING ERRCODE = '42501';
  END IF;

  IF p_full_name IS NULL OR pg_catalog.length(pg_catalog.btrim(p_full_name)) = 0
     OR pg_catalog.length(pg_catalog.btrim(p_full_name)) > 120 THEN
    RAISE EXCEPTION 'A name of 1 to 120 characters is required' USING ERRCODE = '22023';
  END IF;
  IF p_email IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_email)) > 254 THEN
    RAISE EXCEPTION 'Email is too long' USING ERRCODE = '22023';
  END IF;
  IF p_whatsapp_number IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_whatsapp_number)) > 32 THEN
    RAISE EXCEPTION 'WhatsApp number is too long' USING ERRCODE = '22023';
  END IF;
  IF p_avatar_url IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_avatar_url)) > 2048 THEN
    RAISE EXCEPTION 'Avatar URL is too long' USING ERRCODE = '22023';
  END IF;

  UPDATE public.profiles AS p
  SET full_name = pg_catalog.btrim(p_full_name),
      email = NULLIF(pg_catalog.btrim(p_email), ''),
      whatsapp_number = NULLIF(pg_catalog.btrim(p_whatsapp_number), ''),
      avatar_url = coalesce(NULLIF(pg_catalog.btrim(p_avatar_url), ''), p.avatar_url)
  WHERE p.id = p_profile_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.owner_get_staff_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_role text;
  v_status text;
  v_last_login jsonb;
  v_reset_count bigint;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT p.role, p.status INTO v_role, v_status
  FROM public.profiles AS p WHERE p.id = v_actor_id;
  IF NOT FOUND OR v_role <> 'Owner' OR v_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active system owner may read staff statistics' USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.jsonb_build_object('full_name', p.full_name, 'last_login_at', p.last_login_at)
    INTO v_last_login
  FROM public.profiles AS p
  WHERE p.last_login_at IS NOT NULL
  ORDER BY p.last_login_at DESC
  LIMIT 1;
  SELECT pg_catalog.count(*) INTO v_reset_count
  FROM public.profiles AS p WHERE p.passcode_reset_requested IS TRUE;
  RETURN pg_catalog.jsonb_build_object(
    'lastLogin', v_last_login,
    'pendingResetCount', v_reset_count,
    'resetTrackingAvailable', true
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_task_notification_emails()
RETURNS TABLE (email text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT p.role, p.status INTO v_actor_role, v_actor_status
  FROM public.profiles AS p WHERE p.id = v_actor_id;
  IF NOT FOUND OR v_actor_status <> 'active' OR v_actor_role NOT IN ('Owner', 'Admin') THEN
    RAISE EXCEPTION 'Only an active Owner or Admin may view task notification recipients' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT p.email FROM public.profiles AS p
  WHERE p.role IN ('Owner', 'Admin') AND p.status = 'active' AND p.email IS NOT NULL
  ORDER BY p.role, p.full_name;
END;
$function$;

DROP FUNCTION IF EXISTS public.admin_update_profile_fields(uuid, text, uuid, text, text, boolean, text);
CREATE OR REPLACE FUNCTION public.admin_update_profile_fields(
  p_profile_id uuid,
  p_role text,
  p_branch_id uuid,
  p_shift_type text,
  p_status text,
  p_receives_branch_reports boolean,
  p_passcode text DEFAULT NULL,
  p_confirm_registration_identity boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_target_status text;
  v_passcode text := NULLIF(btrim(p_passcode), '');
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT profile.role, profile.status INTO v_actor_role, v_actor_status
  FROM public.profiles AS profile WHERE profile.id = v_actor_id;
  IF NOT FOUND OR v_actor_role <> 'Owner' OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active system owner may change managed profile fields' USING ERRCODE = '42501';
  END IF;
  IF p_profile_id IS NULL OR p_role IS NULL OR p_status IS NULL OR p_shift_type IS NULL OR p_receives_branch_reports IS NULL THEN
    RAISE EXCEPTION 'Required profile fields are missing' USING ERRCODE = '22023';
  END IF;
  IF p_role NOT IN ('Owner', 'Admin', 'Manager', 'Supervisor', 'Barista', 'Kitchen', 'Waiter', 'Quality', 'Quality Manager') THEN
    RAISE EXCEPTION 'Unsupported profile role' USING ERRCODE = '22023';
  END IF;
  IF p_role = 'Owner' AND p_profile_id <> v_actor_id THEN
    RAISE EXCEPTION 'Only the owner may assign the Owner role' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('active', 'pending', 'suspended', 'rejected') THEN
    RAISE EXCEPTION 'Unsupported profile status' USING ERRCODE = '22023';
  END IF;
  IF p_shift_type NOT IN ('Morning', 'Evening', 'Both') THEN
    RAISE EXCEPTION 'Unsupported shift type' USING ERRCODE = '22023';
  END IF;
  IF v_passcode IS NOT NULL AND (length(v_passcode) < 4 OR length(v_passcode) > 20) THEN
    RAISE EXCEPTION 'Passcode must contain 4 to 20 characters' USING ERRCODE = '22023';
  END IF;
  IF p_profile_id = v_actor_id AND (p_role <> v_actor_role OR p_status <> v_actor_status) THEN
    RAISE EXCEPTION 'The active owner cannot change their own role or status' USING ERRCODE = '42501';
  END IF;

  SELECT profile.status INTO v_target_status
  FROM public.profiles AS profile WHERE profile.id = p_profile_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002'; END IF;
  IF v_target_status = 'pending' AND p_status = 'active'
     AND p_confirm_registration_identity IS NOT TRUE THEN
    RAISE EXCEPTION 'Verify the registration identity and email before activating this account' USING ERRCODE = '42501';
  END IF;

  UPDATE public.profiles AS profile
  SET role = p_role,
      branch_id = p_branch_id,
      shift_type = p_shift_type,
      status = p_status,
      receives_branch_reports = p_receives_branch_reports,
      passcode = COALESCE(v_passcode, profile.passcode),
      passcode_reset_requested = CASE WHEN v_passcode IS NULL THEN profile.passcode_reset_requested ELSE false END,
      registration_identity_reviewed_at = CASE
        WHEN v_target_status = 'pending' AND p_status = 'active' AND p_confirm_registration_identity IS TRUE
          THEN pg_catalog.clock_timestamp()
        ELSE profile.registration_identity_reviewed_at
      END,
      registration_identity_reviewed_by = CASE
        WHEN v_target_status = 'pending' AND p_status = 'active' AND p_confirm_registration_identity IS TRUE
          THEN v_actor_id
        ELSE profile.registration_identity_reviewed_by
      END
  WHERE profile.id = p_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002'; END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_change_profile_passcode(p_profile_id uuid, p_passcode text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_passcode text := NULLIF(btrim(p_passcode), '');
BEGIN
  IF v_actor_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT profile.role, profile.status INTO v_actor_role, v_actor_status
  FROM public.profiles AS profile WHERE profile.id = v_actor_id;
  IF NOT FOUND OR v_actor_role <> 'Owner' OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active system owner may change another profile passcode' USING ERRCODE = '42501';
  END IF;
  IF p_profile_id IS NULL OR v_passcode IS NULL OR length(v_passcode) < 4 OR length(v_passcode) > 20 THEN
    RAISE EXCEPTION 'A profile and a 4-to-20 character passcode are required' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles SET passcode = v_passcode, passcode_reset_requested = false WHERE id = p_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002'; END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.change_own_passcode(p_passcode text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_status text;
  v_passcode text := NULLIF(btrim(p_passcode), '');
BEGIN
  IF v_actor_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF v_passcode IS NULL OR length(v_passcode) < 4 OR length(v_passcode) > 20 THEN
    RAISE EXCEPTION 'Passcode must contain 4 to 20 characters' USING ERRCODE = '22023';
  END IF;
  SELECT profile.status INTO v_actor_status FROM public.profiles AS profile WHERE profile.id = v_actor_id;
  IF NOT FOUND OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active profile may change its own passcode' USING ERRCODE = '42501';
  END IF;
  UPDATE public.profiles SET passcode = v_passcode, passcode_reset_requested = false WHERE id = v_actor_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.owner_get_staff_profiles() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_staff_directory() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_staff_for_templates() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_branch_staff_directory(uuid, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_staff_contact(uuid, text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.owner_get_staff_stats() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_task_notification_emails() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_profile_fields(uuid, text, uuid, text, text, boolean, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_change_profile_passcode(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.change_own_passcode(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_get_staff_profiles() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_staff_directory() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_staff_for_templates() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_branch_staff_directory(uuid, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_staff_contact(uuid, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.owner_get_staff_stats() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_task_notification_emails() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_profile_fields(uuid, text, uuid, text, text, boolean, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_change_profile_passcode(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.change_own_passcode(text) TO authenticated;

COMMIT;
