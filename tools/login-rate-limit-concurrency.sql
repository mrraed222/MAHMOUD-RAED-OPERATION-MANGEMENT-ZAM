-- Every transaction uses a different pre-seeded synthetic employee number.
-- No client IP or forwarding header is part of the limiter key.
SET ROLE service_role;
INSERT INTO public.login_rate_limit_concurrency_results (scenario, allowed)
SELECT 'distinct-employees', result.allowed
FROM public.login_with_employee_passcode(
  'LOAD-EMP-' || nextval('public.login_rate_limit_test_employee_seq')::text,
  'wrong-concurrent-passcode'
) AS result;
