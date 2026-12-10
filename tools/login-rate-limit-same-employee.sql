-- Every transaction targets the same seeded synthetic employee and wrong passcode.
SET ROLE service_role;
INSERT INTO public.login_rate_limit_concurrency_results (scenario, allowed)
SELECT 'same-employee', result.allowed
FROM public.login_with_employee_passcode('RATE-LIMIT-EMPLOYEE', 'wrong-concurrent-passcode') AS result;
