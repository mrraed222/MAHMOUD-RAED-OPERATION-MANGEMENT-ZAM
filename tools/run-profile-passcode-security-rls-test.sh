#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PG_CONFIG_BIN="${PG_CONFIG:-$(command -v pg_config || true)}"
if [[ -z "$PG_CONFIG_BIN" ]]; then
  echo "pg_config is required for the isolated profile-security test." >&2
  exit 2
fi
PG_BIN="$("$PG_CONFIG_BIN" --bindir)"
for binary in initdb pg_ctl createdb psql; do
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
echo "PASS combined profile ACL/RPC suite on disposable PostgreSQL"
echo "RESULTS_FILE=$RESULTS"
