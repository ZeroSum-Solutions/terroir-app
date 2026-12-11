#!/usr/bin/env bash
# Exact candidate API guard. No dotenv fallback and no rejected URL logging.
_assert_local_db() {
  local guard_dir
  guard_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  node "$guard_dir/candidate-target.mjs" api || return 1
  if [ -n "${LOCAL_SUPABASE_DB_URL:-}" ]; then
    node "$guard_dir/candidate-target.mjs" db || return 1
  fi
}
_assert_local_db || { return 1 2>/dev/null || exit 1; }
