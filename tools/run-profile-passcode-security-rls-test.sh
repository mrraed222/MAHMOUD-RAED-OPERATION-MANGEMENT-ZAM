#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PG_CONFIG_BIN="${PG_CONFIG:-$(command -v pg_config || true)}"
if [[ -z "$PG_CONFIG_BIN" ]]; then
  echo "pg_config is required for the isolated profile-security test." >&2
  exit 2
fi
PG_BIN="$("$PG_CONFIG_BIN" --bindir)"
for binary in initdb pg_ctl createdb psql pgbench; do
  if [[ ! -x "$PG_BIN/$binary" ]]; then
    echo "Missing PostgreSQL binary: $PG_BIN/$binary" >&2
    exit 2
  fi
done
if [[ "$(id -un)" == root ]]; then
  echo "Run this test as a non-root user; initdb refuses root." >&2
  exit 2
fi

RESULTS="${RESULTS_FILE:-${TMPDIR:-/tmp}/zam-profile-passcode-security-rls.log}"
mkdir -p "$(dirname "$RESULTS")"
TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/zam-profile-security.XXXXXX")"
cleanup() {
  if [[ -f "$TEMP_ROOT/data/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$TEMP_ROOT/data" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$TEMP_ROOT"
}
trap cleanup EXIT INT TERM
mkdir -p "$TEMP_ROOT/socket"
PORT="$(python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    print(sock.getsockname()[1])
PY
)"
"$PG_BIN/initdb" -D "$TEMP_ROOT/data" --auth=trust --username="$(id -un)" --no-locale --encoding=UTF8 >/dev/null
"$PG_BIN/pg_ctl" -D "$TEMP_ROOT/data" -o "-k $TEMP_ROOT/socket -p $PORT -c listen_addresses=''" -l "$TEMP_ROOT/postgres.log" -w start >/dev/null
"$PG_BIN/createdb" -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" zam_profile_security
if ! "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -f "$ROOT/tools/profile-passcode-security-rls.sql" >"$RESULTS" 2>&1; then
  echo "FAIL isolated PostgreSQL/profile-security suite; details follow:" >&2
  tail -n 160 "$RESULTS" >&2
  tail -n 60 "$TEMP_ROOT/postgres.log" >&2
  exit 1
fi
if ! grep -q 'PASS synthetic role, status, reporting and passcode states verified' "$RESULTS"; then
  echo "FAIL expected security assertions did not complete; log follows:" >&2
  tail -n 160 "$RESULTS" >&2
  exit 1
fi
grep 'PASS' "$RESULTS"

run_employee_preflight_failure_case() {
  local case_name="$1"
  local expected_message="$2"
  local setup_flag="${3:-}"
  local db_name="zam_employee_preflight_${case_name}"
  local case_log="$TEMP_ROOT/${case_name}.log"

  "$PG_BIN/createdb" -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" "$db_name"
  if [[ "$setup_flag" == "duplicate" ]]; then
    "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -v duplicate_case=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
      -d "$db_name" -f "$ROOT/tools/profile-passcode-employee-preflight-setup.sql"
  else
    "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
      -d "$db_name" -f "$ROOT/tools/profile-passcode-employee-preflight-setup.sql"
  fi

  if "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
      -d "$db_name" -f "$ROOT/supabase/migrations/20261208223000_hash_profile_passcodes.sql" >"$case_log" 2>&1; then
    echo "FAIL migration unexpectedly accepted ${case_name} employee-number data" >&2
    exit 1
  fi
  if ! grep -Fq "$expected_message" "$case_log"; then
    echo "FAIL migration failed for the wrong reason in ${case_name} case; expected: $expected_message" >&2
    cat "$case_log" >&2
    exit 1
  fi
  "$PG_BIN/dropdb" -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" "$db_name"
  echo "PASS migration rejects ${case_name} employee-number data"
}

run_employee_preflight_failure_case "missing_employee_number" "active profile has no valid employee number"
run_employee_preflight_failure_case "duplicate_employee_number" "employee numbers are duplicated after trimming" "duplicate"

"$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -c 'CREATE TABLE public.login_rate_limit_concurrency_results (scenario text NOT NULL, allowed boolean NOT NULL); CREATE SEQUENCE public.login_rate_limit_test_employee_seq START 1; GRANT INSERT ON public.login_rate_limit_concurrency_results TO service_role; GRANT USAGE, SELECT ON SEQUENCE public.login_rate_limit_test_employee_seq TO service_role;'
"$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -f "$ROOT/tools/login-rate-limit-load-seed.sql"
if ! "$PG_BIN/pgbench" -n -c 20 -j 8 -t 5 \
  -f "$ROOT/tools/login-rate-limit-concurrency.sql" \
  -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" zam_profile_security >"$TEMP_ROOT/pgbench.log" 2>&1; then
  echo "FAIL concurrent rate-limit test; details follow:" >&2
  tail -n 100 "$TEMP_ROOT/pgbench.log" >&2
  exit 1
fi
CONCURRENCY_COUNTS="$("$PG_BIN/psql" -X -qAt -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -c "SELECT count(*) || ':' || count(*) FILTER (WHERE allowed) || ':' || count(*) FILTER (WHERE NOT allowed) FROM public.login_rate_limit_concurrency_results WHERE scenario='distinct-employees'")"
if [[ "$CONCURRENCY_COUNTS" != "100:100:0" ]]; then
  echo "FAIL distinct-employee NAT burst result: expected 100:100:0 (total:allowed:denied), got $CONCURRENCY_COUNTS" >&2
  tail -n 100 "$TEMP_ROOT/pgbench.log" >&2
  exit 1
fi
echo "PASS 100 synthetic employees behind one assumed NAT: $CONCURRENCY_COUNTS (total:allowed:denied; no IP key used)"

"$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -c 'TRUNCATE public.login_rate_limit_concurrency_results;'
if ! "$PG_BIN/pgbench" -n -c 20 -j 8 -t 5 \
  -f "$ROOT/tools/login-rate-limit-same-employee.sql" \
  -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" zam_profile_security >"$TEMP_ROOT/pgbench-same-employee.log" 2>&1; then
  echo "FAIL same-employee rate-limit test; details follow:" >&2
  tail -n 100 "$TEMP_ROOT/pgbench-same-employee.log" >&2
  exit 1
fi
SAME_EMPLOYEE_COUNTS="$("$PG_BIN/psql" -X -qAt -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -c "SELECT count(*) || ':' || count(*) FILTER (WHERE allowed) || ':' || count(*) FILTER (WHERE NOT allowed) FROM public.login_rate_limit_concurrency_results WHERE scenario='same-employee'")"
if [[ "$SAME_EMPLOYEE_COUNTS" != "100:5:95" ]]; then
  echo "FAIL same-employee burst result: expected 100:5:95 (total:allowed:denied), got $SAME_EMPLOYEE_COUNTS" >&2
  tail -n 100 "$TEMP_ROOT/pgbench-same-employee.log" >&2
  exit 1
fi
echo "PASS 100 concurrent wrong-passcode attempts on one synthetic employee: $SAME_EMPLOYEE_COUNTS (total:allowed:denied; 5-failure policy)"

"$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -c 'TRUNCATE public.login_rate_limit_concurrency_results;'
if ! "$PG_BIN/pgbench" -n -c 20 -j 8 -t 5 \
  -f "$ROOT/tools/turnstile-token-replay-concurrency.sql" \
  -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" zam_profile_security >"$TEMP_ROOT/pgbench-turnstile-replay.log" 2>&1; then
  echo "FAIL same-token Turnstile replay test; details follow:" >&2
  tail -n 100 "$TEMP_ROOT/pgbench-turnstile-replay.log" >&2
  exit 1
fi
TURNSTILE_REPLAY_COUNTS="$("$PG_BIN/psql" -X -qAt -v ON_ERROR_STOP=1 -h "$TEMP_ROOT/socket" -p "$PORT" -U "$(id -un)" \
  -d zam_profile_security -c "SELECT count(*) || ':' || count(*) FILTER (WHERE allowed) || ':' || count(*) FILTER (WHERE NOT allowed) FROM public.login_rate_limit_concurrency_results WHERE scenario='turnstile-same-token'")"
if [[ "$TURNSTILE_REPLAY_COUNTS" != "100:1:99" ]]; then
  echo "FAIL same-token Turnstile result: expected 100:1:99 (total:accepted:rejected), got $TURNSTILE_REPLAY_COUNTS" >&2
  tail -n 100 "$TEMP_ROOT/pgbench-turnstile-replay.log" >&2
  exit 1
fi
echo "PASS 100 concurrent reservations of one synthetic Turnstile token: $TURNSTILE_REPLAY_COUNTS (total:accepted:rejected)"
echo "PASS combined profile ACL/RPC suite on disposable PostgreSQL"
echo "RESULTS_FILE=$RESULTS"
