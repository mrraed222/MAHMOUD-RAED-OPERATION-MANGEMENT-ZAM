#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
pg_virtualenv psql -v ON_ERROR_STOP=1 -d postgres -f "$root/tools/atomic-checklist-template-group-reorder.test.sql"
