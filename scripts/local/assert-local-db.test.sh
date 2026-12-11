#!/usr/bin/env bash
# scripts/local/assert-local-db.test.sh
#
# Probe matrix for scripts/local/assert-local-db.sh's port-scoping guard,
# plus (below) a probe for scripts/local/wait-for-api-ready.sh's HTTP-code
# capture — kept in this file rather than a new one so `bash
# scripts/local/assert-local-db.test.sh` remains the single command that
# exercises this repo's local-stack safety probes.
# Not wired into `pnpm test` — this repo has no scripts/ test runner
# precedent (vitest covers src/, not scripts/). Run directly:
#   bash scripts/local/assert-local-db.test.sh
#
# Every probe below runs assert-local-db.sh as a subprocess (never sourced)
# so a REFUSING exit never kills this test script's own shell.

set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

pass=0
fail=0

check() {
  local desc="$1" expected="$2" actual="$3"
  if [ "$actual" -eq "$expected" ]; then
    echo "PASS: $desc (exit $actual)"
    pass=$((pass + 1))
  else
    echo "FAIL: $desc (expected exit $expected, got $actual)"
    fail=$((fail + 1))
  fi
}

check_str() {
  local desc="$1" expected="$2" actual="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS: $desc (got '$actual')"
    pass=$((pass + 1))
  else
    echo "FAIL: $desc (expected '$expected', got '$actual')"
    fail=$((fail + 1))
  fi
}

probe_url() {
  # String-only: the guard never issues a network request, so this is safe
  # even for the hosted production URL case below.
  NEXT_PUBLIC_SUPABASE_URL="$1" bash scripts/local/assert-local-db.sh >/dev/null 2>&1
}

probe_url "http://127.0.0.1:54321"
check "54321 (another project's local stack) refused" 1 $?

probe_url "http://127.0.0.1:55321"
check "55321 (another project's local stack) refused" 1 $?

probe_url "http://127.0.0.1:56321"
check "56321 (another project's local stack) refused" 1 $?

probe_url "https://fake-hosted-project.supabase.co"
check "hosted URL refused (string comparison only — no request sent)" 1 $?

probe_url "http://127.0.0.1:57321"
check "57321 (legacy stack) refused" 1 $?

probe_url "http://127.0.0.1:58321"
check "58321 (candidate stack) passes" 0 $?

NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:58321 LOCAL_SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:57322/postgres bash scripts/local/assert-local-db.sh >/dev/null 2>&1
check "candidate API with legacy SQL refused" 1 $?

# Unset env + no .env.local: run from an isolated temp dir carrying only
# this repo's supabase/config.toml (for port derivation) and the guard
# script itself — no .env.local for the fallback path to find.
tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT
mkdir -p "$tmpdir/supabase" "$tmpdir/scripts/local"
cp supabase/config.toml "$tmpdir/supabase/config.toml"
cp scripts/local/assert-local-db.sh scripts/local/candidate-target.mjs "$tmpdir/scripts/local/"
( cd "$tmpdir" && env -u NEXT_PUBLIC_SUPABASE_URL bash scripts/local/assert-local-db.sh >/dev/null 2>&1 )
check "unset env + no .env.local refused" 1 $?

# Readiness must reject an old target/container before HTTP or Docker activity.
source scripts/local/wait-for-api-ready.sh
_wait_for_api_ready http://127.0.0.1:57321 fake-key >/dev/null 2>&1
check "readiness rejects old API" 1 $?
_wait_for_api_ready http://127.0.0.1:58321 fake-key supabase_kong_terroir-vw-local >/dev/null 2>&1
check "readiness rejects forged old container" 1 $?

closed_port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
unreachable_code="$(_http_code "http://127.0.0.1:${closed_port}/auth/v1/health")"
check_str "unreachable API reports exactly 000" "000" "$unreachable_code"
unreachable_code_with_headers="$(_http_code "http://127.0.0.1:${closed_port}/rest/v1/" -H "apikey: fake-key")"
check_str "unreachable API reports 000 with headers" "000" "$unreachable_code_with_headers"
echo "assert-local-db.test.sh: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
