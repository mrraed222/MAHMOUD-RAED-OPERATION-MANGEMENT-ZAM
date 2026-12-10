-- Proposed local-only migration. Do not apply to production without owner approval.
-- Prerequisite: provision a random >=32-byte secret in Supabase Vault under the
-- name `zam_profiles_passcode_pepper`; use it only for passcode fingerprints in this database.
-- The raw `profiles.passcode` column is removed in this transaction. The migration
-- intentionally has no reverse migration that restores plaintext.
BEGIN;

-- The table-wide lock prevents registration/passcode changes racing the backfill.
LOCK TABLE public.profiles IN ACCESS EXCLUSIVE MODE;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE private.profile_passcode_write_authorizations (
  transaction_id bigint NOT NULL,
  backend_pid integer NOT NULL,
  profile_id uuid NOT NULL,
  PRIMARY KEY (transaction_id, backend_pid, profile_id)
);
ALTER TABLE private.profile_passcode_write_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.profile_passcode_write_authorizations FROM PUBLIC, anon, authenticated, service_role;

DO $preflight$
DECLARE
  v_profile_rel regclass := pg_catalog.to_regclass('public.profiles');
  v_pepper_count bigint;
  v_pepper_bytes integer;
BEGIN
  IF v_profile_rel IS NULL THEN
    RAISE EXCEPTION 'Passcode migration blocked: public.profiles is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'passcode'
  ) THEN
    RAISE EXCEPTION 'Passcode migration blocked: expected the legacy passcode column';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'employee_number'
  ) THEN
    RAISE EXCEPTION 'Passcode migration blocked: profiles.employee_number is missing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles'
      AND column_name IN ('passcode_hash', 'passcode_fingerprint')
  ) THEN
    RAISE EXCEPTION 'Passcode migration blocked: hash columns already exist; inspect the current schema';
  END IF;
  IF pg_catalog.to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'Passcode migration blocked: Supabase Vault is unavailable';
  END IF;
  EXECUTE $sql$
    SELECT pg_catalog.count(*), pg_catalog.max(pg_catalog.octet_length(pg_catalog.convert_to(decrypted_secret, 'UTF8')))
    FROM vault.decrypted_secrets
    WHERE name = 'zam_profiles_passcode_pepper'
      AND decrypted_secret IS NOT NULL
  $sql$ INTO v_pepper_count, v_pepper_bytes;
  IF v_pepper_count <> 1 OR v_pepper_bytes < 32 THEN
    RAISE EXCEPTION 'Passcode migration blocked: the required Vault pepper is missing or too short';
  END IF;
  IF pg_catalog.to_regprocedure('extensions.hmac(bytea,bytea,text)') IS NULL
     OR pg_catalog.to_regprocedure('extensions.crypt(text,text)') IS NULL
     OR pg_catalog.to_regprocedure('extensions.gen_salt(text,integer)') IS NULL THEN
    RAISE EXCEPTION 'Passcode migration blocked: pgcrypto is not installed in the extensions schema';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION private.normalize_profile_passcode(p_passcode text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $function$
  SELECT pg_catalog.translate(
    p_passcode,
    '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
    '01234567890123456789'
  )
$function$;

CREATE OR REPLACE FUNCTION private.profile_passcode_pepper()
RETURNS bytea
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, vault
AS $function$
DECLARE
  v_secret text;
BEGIN
  SELECT secret.decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets AS secret
  WHERE secret.name = 'zam_profiles_passcode_pepper';
  IF v_secret IS NULL OR pg_catalog.octet_length(pg_catalog.convert_to(v_secret, 'UTF8')) < 32 THEN
    RAISE EXCEPTION 'Passcode verification is not configured' USING ERRCODE = '55000';
  END IF;
  RETURN pg_catalog.convert_to(v_secret, 'UTF8');
END;
$function$;

CREATE OR REPLACE FUNCTION private.profile_passcode_fingerprint(p_passcode text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, extensions, private, vault
AS $function$
DECLARE
  v_normalized text;
BEGIN
  IF p_passcode IS NULL THEN
    RAISE EXCEPTION 'A passcode is required' USING ERRCODE = '22023';
  END IF;
  v_normalized := private.normalize_profile_passcode(p_passcode);
  IF pg_catalog.length(v_normalized) < 4 OR pg_catalog.length(v_normalized) > 20 THEN
    RAISE EXCEPTION 'Passcode must contain 4 to 20 characters' USING ERRCODE = '22023';
  END IF;
  RETURN pg_catalog.encode(
    extensions.hmac(
      pg_catalog.convert_to(v_normalized, 'UTF8'),
      private.profile_passcode_pepper(),
      'sha256'
    ),
    'hex'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.profile_passcode_hash(p_passcode text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, extensions, private, vault
AS $function$
DECLARE
  v_fingerprint text;
BEGIN
  v_fingerprint := private.profile_passcode_fingerprint(p_passcode);
  RETURN extensions.crypt(v_fingerprint, extensions.gen_salt('bf', 12));
END;
$function$;

REVOKE ALL ON FUNCTION private.normalize_profile_passcode(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.profile_passcode_pepper() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.profile_passcode_fingerprint(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.profile_passcode_hash(text) FROM PUBLIC, anon, authenticated;

DO $data_preflight$
DECLARE
  v_invalid_count bigint;
  v_normalized_duplicates boolean;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.profiles AS profile
    WHERE profile.status = 'active'
      AND (
        NULLIF(pg_catalog.btrim(profile.employee_number), '') IS NULL
        OR pg_catalog.length(pg_catalog.btrim(profile.employee_number)) > 32
        OR pg_catalog.btrim(profile.employee_number) ~ '[[:cntrl:]]'
      )
  ) THEN
    RAISE EXCEPTION 'Passcode migration blocked: an active profile has no valid employee number';
  END IF;

  IF EXISTS (
    SELECT pg_catalog.btrim(profile.employee_number)
    FROM public.profiles AS profile
    WHERE NULLIF(pg_catalog.btrim(profile.employee_number), '') IS NOT NULL
    GROUP BY pg_catalog.btrim(profile.employee_number)
    HAVING pg_catalog.count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Passcode migration blocked: employee numbers are duplicated after trimming';
  END IF;

  SELECT pg_catalog.count(*) INTO v_invalid_count
  FROM public.profiles AS profile
  WHERE profile.passcode IS NULL
     OR pg_catalog.length(profile.passcode) < 4
     OR pg_catalog.length(profile.passcode) > 20;
  IF v_invalid_count > 0 THEN
    RAISE EXCEPTION 'Passcode migration blocked: one or more legacy rows have an invalid length';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM (
      SELECT private.profile_passcode_fingerprint(profile.passcode) AS fingerprint
      FROM public.profiles AS profile
      GROUP BY private.profile_passcode_fingerprint(profile.passcode)
      HAVING pg_catalog.count(*) > 1
    ) AS collisions
  ) INTO v_normalized_duplicates;
  IF v_normalized_duplicates THEN
    RAISE EXCEPTION 'Passcode migration blocked: legacy codes collide after login normalization';
  END IF;
END;
$data_preflight$;

CREATE UNIQUE INDEX profiles_employee_number_trimmed_uidx
  ON public.profiles (pg_catalog.btrim(employee_number))
  WHERE employee_number IS NOT NULL AND pg_catalog.btrim(employee_number) <> '';

ALTER TABLE public.profiles
  ADD COLUMN passcode_hash text,
  ADD COLUMN passcode_fingerprint text;

-- Backfill in place: no plaintext shadow column or plaintext export is created.
UPDATE public.profiles AS profile
SET passcode_fingerprint = private.profile_passcode_fingerprint(profile.passcode),
    passcode_hash = extensions.crypt(
      private.profile_passcode_fingerprint(profile.passcode),
      extensions.gen_salt('bf', 12)
    );

ALTER TABLE public.profiles
  ALTER COLUMN passcode_hash SET NOT NULL,
  ALTER COLUMN passcode_fingerprint SET NOT NULL,
  ADD CONSTRAINT profiles_passcode_fingerprint_key UNIQUE (passcode_fingerprint);

CREATE OR REPLACE FUNCTION private.set_profile_passcode(p_profile_id uuid, p_passcode text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, private, extensions, auth, vault
AS $function$
DECLARE
  v_passcode text := private.normalize_profile_passcode(pg_catalog.btrim(p_passcode));
  v_fingerprint text;
  v_hash text;
BEGIN
  IF p_profile_id IS NULL OR v_passcode IS NULL
     OR pg_catalog.length(v_passcode) < 4 OR pg_catalog.length(v_passcode) > 20 THEN
    RAISE EXCEPTION 'Passcode must contain 4 to 20 characters' USING ERRCODE = '22023';
  END IF;
  v_fingerprint := private.profile_passcode_fingerprint(v_passcode);
  v_hash := extensions.crypt(v_fingerprint, extensions.gen_salt('bf', 12));
  INSERT INTO private.profile_passcode_write_authorizations (transaction_id, backend_pid, profile_id)
  VALUES (pg_catalog.txid_current(), pg_catalog.pg_backend_pid(), p_profile_id)
  ON CONFLICT (transaction_id, backend_pid, profile_id) DO NOTHING;
  UPDATE public.profiles AS profile
  SET passcode_fingerprint = v_fingerprint,
      passcode_hash = v_hash,
      passcode_reset_requested = false
  WHERE profile.id = p_profile_id;
  IF NOT FOUND THEN
    DELETE FROM private.profile_passcode_write_authorizations AS authz
    WHERE authz.transaction_id = pg_catalog.txid_current()
      AND authz.backend_pid = pg_catalog.pg_backend_pid()
      AND authz.profile_id = p_profile_id;
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;
  DELETE FROM private.profile_passcode_write_authorizations AS authz
  WHERE authz.transaction_id = pg_catalog.txid_current()
    AND authz.backend_pid = pg_catalog.pg_backend_pid()
    AND authz.profile_id = p_profile_id;
END;
$function$;
REVOKE ALL ON FUNCTION private.set_profile_passcode(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.profiles_passcode_exists(p_passcode text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private, extensions, vault
AS $function$
DECLARE
  v_fingerprint text := private.profile_passcode_fingerprint(p_passcode);
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles AS profile
    WHERE profile.passcode_fingerprint = v_fingerprint
  );
END;
$function$;

DROP FUNCTION IF EXISTS public.find_profile_by_passcode(text);
DROP FUNCTION IF EXISTS public.find_profile_by_passcode(text, text);
DROP FUNCTION IF EXISTS public.consume_login_attempt_rate_limit(text, integer, integer, integer, integer);

-- One database transaction serializes each known employee, checks both rolling
-- failure windows, verifies the hash, and inserts an event only for a wrong code.
-- Successes and unknown employee numbers never consume or create failure events.
CREATE OR REPLACE FUNCTION public.login_with_employee_passcode(
  p_employee_number text,
  p_passcode text
)
RETURNS TABLE (
  allowed boolean,
  authenticated boolean,
  retry_after_seconds integer,
  profile jsonb
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, private, extensions, vault
AS $function$
DECLARE
  v_employee_number text := pg_catalog.btrim(p_employee_number);
  v_profile public.profiles%ROWTYPE;
  v_rate_limit_pepper text;
  v_employee_fingerprint text;
  v_passcode_fingerprint text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_short_window interval := interval '15 minutes';
  v_long_window interval := interval '24 hours';
  v_short_failures integer := 0;
  v_long_failures integer := 0;
  v_oldest_short timestamptz;
  v_oldest_long timestamptz;
  v_retry_after integer := 0;
BEGIN
  IF v_employee_number IS NULL OR pg_catalog.length(v_employee_number) NOT BETWEEN 1 AND 32
     OR v_employee_number ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'A valid employee number is required' USING ERRCODE = '22023';
  END IF;
  IF p_passcode IS NULL THEN
    RAISE EXCEPTION 'A passcode is required' USING ERRCODE = '22023';
  END IF;

  -- Do not persist arbitrary unknown identifiers or reveal whether one exists.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles AS candidate
    WHERE pg_catalog.btrim(candidate.employee_number) = v_employee_number
  ) THEN
    RETURN QUERY SELECT true, false, 0, NULL::jsonb;
    RETURN;
  END IF;

  SELECT secret.decrypted_secret INTO v_rate_limit_pepper
  FROM vault.decrypted_secrets AS secret
  WHERE secret.name = 'zam_login_rate_limit_pepper';
  IF v_rate_limit_pepper IS NULL
     OR pg_catalog.octet_length(pg_catalog.convert_to(v_rate_limit_pepper, 'UTF8')) < 32 THEN
    RAISE EXCEPTION 'Login rate limiting is not configured' USING ERRCODE = '55000';
  END IF;
  v_employee_fingerprint := pg_catalog.encode(
    extensions.hmac(
      pg_catalog.convert_to(v_employee_number, 'UTF8'),
      pg_catalog.convert_to(v_rate_limit_pepper, 'UTF8'),
      'sha256'
    ),
    'hex'
  );

  -- Lock before reading counters and retain the profile row lock through password verification.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_employee_fingerprint, 0));
  SELECT candidate.* INTO v_profile
  FROM public.profiles AS candidate
  WHERE pg_catalog.btrim(candidate.employee_number) = v_employee_number
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT true, false, 0, NULL::jsonb;
    RETURN;
  END IF;

  -- Bounded cleanup; only the 24-hour moving window is retained for decisions.
  WITH expired AS (
    SELECT event.event_id
    FROM private.login_rate_limit_attempts AS event
    WHERE event.attempted_at <= v_now - v_long_window
    ORDER BY event.attempted_at
    LIMIT 100
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM private.login_rate_limit_attempts AS event
  USING expired
  WHERE event.event_id = expired.event_id;

  SELECT
    (pg_catalog.count(*) FILTER (WHERE event.attempted_at > v_now - v_short_window))::integer,
    pg_catalog.count(*)::integer,
    pg_catalog.min(event.attempted_at) FILTER (WHERE event.attempted_at > v_now - v_short_window),
    pg_catalog.min(event.attempted_at)
  INTO v_short_failures, v_long_failures, v_oldest_short, v_oldest_long
  FROM private.login_rate_limit_attempts AS event
  WHERE event.employee_fingerprint = v_employee_fingerprint
    AND event.attempted_at > v_now - v_long_window;

  IF v_short_failures >= 5 THEN
    v_retry_after := GREATEST(
      v_retry_after,
      GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM (v_oldest_short + v_short_window - v_now)))::integer)
    );
  END IF;
  IF v_long_failures >= 20 THEN
    v_retry_after := GREATEST(
      v_retry_after,
      GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM (v_oldest_long + v_long_window - v_now)))::integer)
    );
  END IF;
  IF v_retry_after > 0 THEN
    RETURN QUERY SELECT false, false, v_retry_after, NULL::jsonb;
    RETURN;
  END IF;

  -- Bad-shape strings count as failed attempts too, but never reach HMAC/bcrypt.
  IF pg_catalog.length(p_passcode) NOT BETWEEN 4 AND 20 THEN
    INSERT INTO private.login_rate_limit_attempts (employee_fingerprint, attempted_at)
    VALUES (v_employee_fingerprint, v_now);
    RETURN QUERY SELECT true, false, 0, NULL::jsonb;
    RETURN;
  END IF;

  v_passcode_fingerprint := private.profile_passcode_fingerprint(p_passcode);
  IF v_profile.passcode_fingerprint IS DISTINCT FROM v_passcode_fingerprint
     OR extensions.crypt(v_passcode_fingerprint, v_profile.passcode_hash) IS DISTINCT FROM v_profile.passcode_hash THEN
    INSERT INTO private.login_rate_limit_attempts (employee_fingerprint, attempted_at)
    VALUES (v_employee_fingerprint, v_now);
    RETURN QUERY SELECT true, false, 0, NULL::jsonb;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, true, 0,
    pg_catalog.jsonb_build_object(
      'id', v_profile.id,
      'full_name', v_profile.full_name,
      'email', v_profile.email,
      'role', v_profile.role,
      'branch_id', v_profile.branch_id,
      'employee_number', v_profile.employee_number,
      'status', v_profile.status,
      'whatsapp_number', v_profile.whatsapp_number,
      'avatar_url', v_profile.avatar_url,
      'receives_branch_reports', v_profile.receives_branch_reports,
      'shift_type', v_profile.shift_type,
      'passcode_reset_requested', v_profile.passcode_reset_requested,
      'last_login_at', v_profile.last_login_at,
      'created_at', v_profile.created_at,
      'branches', CASE WHEN v_profile.branch_id IS NULL THEN NULL
                       ELSE (SELECT pg_catalog.jsonb_build_object('name', branch.name)
                             FROM public.branches AS branch WHERE branch.id = v_profile.branch_id) END
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.register_pending_profile(
  p_id uuid,
  p_full_name text,
  p_employee_number text,
  p_email text,
  p_whatsapp_number text,
  p_passcode text,
  p_role text,
  p_branch_id uuid,
  p_avatar_url text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, private, extensions, vault
AS $function$
DECLARE
  v_passcode text := private.normalize_profile_passcode(pg_catalog.btrim(p_passcode));
  v_employee_number text := NULLIF(pg_catalog.btrim(p_employee_number), '');
  v_fingerprint text;
  v_hash text;
  v_id uuid;
  v_full_name text;
  v_email text;
  v_role text;
  v_branch_id uuid;
  v_status text;
  v_whatsapp_number text;
  v_avatar_url text;
  v_receives_branch_reports boolean;
  v_shift_type text;
  v_created_at timestamptz;
BEGIN
  IF p_id IS NULL OR p_full_name IS NULL OR pg_catalog.length(pg_catalog.btrim(p_full_name)) NOT BETWEEN 1 AND 120
     OR p_email IS NULL OR v_employee_number IS NULL OR pg_catalog.length(v_employee_number) > 32
     OR v_employee_number ~ '[[:cntrl:]]'
     OR p_role NOT IN ('Barista', 'Supervisor', 'Kitchen', 'Waiter')
     OR v_passcode IS NULL OR pg_catalog.length(v_passcode) NOT BETWEEN 4 AND 20 THEN
    RAISE EXCEPTION 'Registration profile is invalid' USING ERRCODE = '22023';
  END IF;
  v_fingerprint := private.profile_passcode_fingerprint(v_passcode);
  v_hash := extensions.crypt(v_fingerprint, extensions.gen_salt('bf', 12));

  INSERT INTO public.profiles (
    id, full_name, employee_number, email, whatsapp_number,
    passcode_hash, passcode_fingerprint, role, branch_id, avatar_url, status
  ) VALUES (
    p_id, pg_catalog.btrim(p_full_name), v_employee_number, pg_catalog.lower(pg_catalog.btrim(p_email)),
    NULLIF(pg_catalog.btrim(p_whatsapp_number), ''), v_hash, v_fingerprint,
    p_role, p_branch_id, p_avatar_url, 'pending'
  )
  RETURNING id, full_name, email, employee_number, role, branch_id, status,
            whatsapp_number, avatar_url, receives_branch_reports, shift_type, created_at
  INTO v_id, v_full_name, v_email, v_employee_number, v_role, v_branch_id, v_status,
       v_whatsapp_number, v_avatar_url, v_receives_branch_reports, v_shift_type, v_created_at;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_id, 'full_name', v_full_name, 'email', v_email,
    'employee_number', v_employee_number, 'role', v_role, 'branch_id', v_branch_id,
    'status', v_status, 'whatsapp_number', v_whatsapp_number, 'avatar_url', v_avatar_url,
    'receives_branch_reports', v_receives_branch_reports, 'shift_type', v_shift_type,
    'created_at', v_created_at
  );
EXCEPTION WHEN unique_violation THEN
  -- Do not echo duplicate values or fingerprints in a response or database notice.
  RAISE EXCEPTION 'Registration conflicts with a unique profile value' USING ERRCODE = '23505';
END;
$function$;

-- Preserve the existing RPC contracts used by the permissions screen, but hash
-- every write before it reaches the profiles row.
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
SET search_path = pg_catalog, public, private, auth, extensions, vault
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_target_status text;
  v_passcode text := NULLIF(pg_catalog.btrim(p_passcode), '');
BEGIN
  IF v_actor_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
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
  IF v_passcode IS NOT NULL AND (pg_catalog.length(v_passcode) < 4 OR pg_catalog.length(v_passcode) > 20) THEN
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
  IF v_passcode IS NOT NULL THEN
    PERFORM private.set_profile_passcode(p_profile_id, v_passcode);
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_change_profile_passcode(p_profile_id uuid, p_passcode text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, vault
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_actor_status text;
  v_passcode text := NULLIF(pg_catalog.btrim(p_passcode), '');
BEGIN
  IF v_actor_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT profile.role, profile.status INTO v_actor_role, v_actor_status
  FROM public.profiles AS profile WHERE profile.id = v_actor_id;
  IF NOT FOUND OR v_actor_role <> 'Owner' OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active system owner may change another profile passcode' USING ERRCODE = '42501';
  END IF;
  IF p_profile_id IS NULL OR v_passcode IS NULL OR pg_catalog.length(v_passcode) < 4 OR pg_catalog.length(v_passcode) > 20 THEN
    RAISE EXCEPTION 'A profile and a 4-to-20 character passcode are required' USING ERRCODE = '22023';
  END IF;
  PERFORM private.set_profile_passcode(p_profile_id, v_passcode);
END;
$function$;

CREATE OR REPLACE FUNCTION public.change_own_passcode(p_passcode text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, vault
AS $function$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_status text;
  v_passcode text := NULLIF(pg_catalog.btrim(p_passcode), '');
BEGIN
  IF v_actor_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF v_passcode IS NULL OR pg_catalog.length(v_passcode) < 4 OR pg_catalog.length(v_passcode) > 20 THEN
    RAISE EXCEPTION 'Passcode must contain 4 to 20 characters' USING ERRCODE = '22023';
  END IF;
  SELECT profile.status INTO v_actor_status
  FROM public.profiles AS profile WHERE profile.id = v_actor_id;
  IF NOT FOUND OR v_actor_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active profile may change its own passcode' USING ERRCODE = '42501';
  END IF;
  PERFORM private.set_profile_passcode(v_actor_id, v_passcode);
END;
$function$;

-- Explicitly limited service-only RPC surface for login and public registration.
REVOKE ALL ON FUNCTION public.profiles_passcode_exists(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.login_with_employee_passcode(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.register_pending_profile(uuid, text, text, text, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.profiles_passcode_exists(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.login_with_employee_passcode(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.register_pending_profile(uuid, text, text, text, text, text, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_update_profile_fields(uuid, text, uuid, text, text, boolean, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_change_profile_passcode(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.change_own_passcode(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_profile_fields(uuid, text, uuid, text, text, boolean, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_change_profile_passcode(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.change_own_passcode(text) TO authenticated;

-- Preserve only the same safe self-service column grants; new credential columns
-- are never directly available through PostgREST to anon/authenticated.
REVOKE ALL PRIVILEGES ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, full_name, email, role, branch_id, created_at, whatsapp_number,
  avatar_url, employee_number, status, receives_branch_reports, shift_type
) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (
  full_name, email, whatsapp_number, avatar_url
) ON TABLE public.profiles TO authenticated;

-- Replace the live guard while the legacy column still exists. The old trigger
-- reads NEW.passcode; after this point it protects the hash/fingerprint contract instead.
CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_passcode_write_authorized boolean;
  v_credential_changed boolean;
BEGIN
  IF auth.role() = 'service_role'
     OR public.current_user_role() = 'Owner'
     OR public.has_admin_permission('staff') THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'Profile privilege escalation is not allowed' USING ERRCODE = '42501';
  END IF;

  v_credential_changed := NEW.passcode_hash IS DISTINCT FROM OLD.passcode_hash
    OR NEW.passcode_fingerprint IS DISTINCT FROM OLD.passcode_fingerprint;
  SELECT EXISTS (
    SELECT 1
    FROM private.profile_passcode_write_authorizations AS authz
    WHERE authz.transaction_id = pg_catalog.txid_current()
      AND authz.backend_pid = pg_catalog.pg_backend_pid()
      AND authz.profile_id = NEW.id
  ) INTO v_passcode_write_authorized;
  IF NEW.passcode_reset_requested IS DISTINCT FROM OLD.passcode_reset_requested
     AND NOT (
       NEW.id IS NOT DISTINCT FROM auth.uid()
       AND NEW.passcode_reset_requested IS FALSE
       AND NEW.passcode_hash IS DISTINCT FROM OLD.passcode_hash
       AND v_passcode_write_authorized
     ) THEN
    RAISE EXCEPTION 'Passcode reset flag changes are not allowed' USING ERRCODE = '42501';
  END IF;

  -- Only the revoked SECURITY DEFINER setter can create the private transaction row;
  -- this protects credentials even if their table grants are widened.
  IF v_credential_changed
     AND (NOT v_passcode_write_authorized OR NEW.id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Profile credential changes are not allowed' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

-- Remove the legacy logical storage. A post-commit VACUUM FULL is needed to rewrite
-- dead tuples; historical WAL/backups require separate retention handling.
ALTER TABLE public.profiles ALTER COLUMN passcode DROP NOT NULL;
UPDATE public.profiles SET passcode = NULL;
ALTER TABLE public.profiles DROP COLUMN passcode;

NOTIFY pgrst, 'reload schema';
COMMIT;
