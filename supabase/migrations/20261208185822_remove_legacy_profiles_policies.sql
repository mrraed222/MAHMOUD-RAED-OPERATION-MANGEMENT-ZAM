-- Remove legacy permissive policies that survived the first profile-hardening migration.
-- Direct client access is self-row only; scoped staff/branch access goes through guarded RPCs.
BEGIN;
DROP POLICY IF EXISTS "Owner and Admin read all profiles" ON public.profiles;
DROP POLICY IF EXISTS "Owner can manage all profiles" ON public.profiles;
DROP POLICY IF EXISTS "Permitted admin can manage staff" ON public.profiles;
DROP POLICY IF EXISTS "Supervisors read own branch profiles only" ON public.profiles;
DROP POLICY IF EXISTS "Users can read own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
COMMIT;
