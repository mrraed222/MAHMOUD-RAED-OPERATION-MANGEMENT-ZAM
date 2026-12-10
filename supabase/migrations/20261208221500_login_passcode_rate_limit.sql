-- LOCAL PROTOTYPE ONLY; do not apply/deploy until the owner approves the complete change set.
-- This migration creates private rate-limit state and short-lived Turnstile replay reservations.
-- The atomic login RPC is defined after the passcode hash helpers in
-- 20261208223000_hash_profile_passcodes.sql.
-- Provision a separate random >=32-byte Vault secret named `zam_login_rate_limit_pepper`.
BEGIN;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS private;
DO $preflight$
DECLARE
  v_pepper_count bigint;
  v_pepper_bytes integer;
BEGIN
  IF pg_catalog.to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'Login rate-limit migration blocked: Supabase Vault is unavailable';
  END IF;
  EXECUTE $sql$
    SELECT pg_catalog.count(*), pg_catalog.max(pg_catalog.octet_length(pg_catalog.convert_to(decrypted_secret, 'UTF8')))
    FROM vault.decrypted_secrets
    WHERE name = 'zam_login_rate_limit_pepper'
      AND decrypted_secret IS NOT NULL
  $sql$ INTO v_pepper_count, v_pepper_bytes;
  IF v_pepper_count <> 1 OR v_pepper_bytes < 32 THEN
    RAISE EXCEPTION 'Login rate-limit migration blocked: the separate Vault pepper is missing or too short';
  END IF;
  IF pg_catalog.to_regprocedure('extensions.hmac(bytea,bytea,text)') IS NULL THEN
    RAISE EXCEPTION 'Login rate-limit migration blocked: pgcrypto hmac is unavailable';
  END IF;
END;
$preflight$;
CREATE TABLE private.login_rate_limit_attempts (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_fingerprint text NOT NULL CHECK (employee_fingerprint ~ '^[0-9a-f]{64}$'),
  attempted_at timestamptz NOT NULL
);
CREATE INDEX login_rate_limit_attempts_employee_time_idx
  ON private.login_rate_limit_attempts (employee_fingerprint, attempted_at DESC);
CREATE INDEX login_rate_limit_attempts_time_idx
  ON private.login_rate_limit_attempts (attempted_at);
ALTER TABLE private.login_rate_limit_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.login_rate_limit_attempts FROM PUBLIC, anon, authenticated, service_role;

-- The Edge Function stores only an HMAC fingerprint of a Siteverify-accepted token.
-- TURNSTILE_TOKEN_REPLAY_PEPPER is a separate Edge Function secret; raw tokens are never persisted.
CREATE TABLE private.turnstile_token_uses (
  token_fingerprint text PRIMARY KEY CHECK (token_fingerprint ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL
);
CREATE INDEX turnstile_token_uses_expiry_idx
  ON private.turnstile_token_uses (expires_at);
ALTER TABLE private.turnstile_token_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.turnstile_token_uses FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.consume_turnstile_token(p_token_fingerprint text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, private
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A valid Turnstile token fingerprint is required' USING ERRCODE = '22023';
  END IF;

  -- Bound routine cleanup while retaining a unique key for atomic duplicate rejection.
  WITH expired AS (
    SELECT reservation.token_fingerprint
    FROM private.turnstile_token_uses AS reservation
    WHERE reservation.expires_at <= v_now
    ORDER BY reservation.expires_at
    LIMIT 100
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM private.turnstile_token_uses AS reservation
  USING expired
  WHERE reservation.token_fingerprint = expired.token_fingerprint;

  -- If an expired copy was outside the bounded cleanup batch, remove this key directly.
  DELETE FROM private.turnstile_token_uses AS reservation
  WHERE reservation.token_fingerprint = p_token_fingerprint
    AND reservation.expires_at <= v_now;

  INSERT INTO private.turnstile_token_uses (token_fingerprint, expires_at)
  VALUES (p_token_fingerprint, v_now + interval '10 minutes')
  ON CONFLICT (token_fingerprint) DO NOTHING;
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.consume_turnstile_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_turnstile_token(text) TO service_role;
COMMIT;
