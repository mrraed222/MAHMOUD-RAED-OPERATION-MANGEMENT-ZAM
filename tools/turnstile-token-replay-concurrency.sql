INSERT INTO public.login_rate_limit_concurrency_results (scenario, allowed)
VALUES ('turnstile-same-token', public.consume_turnstile_token(repeat('b', 64)));
