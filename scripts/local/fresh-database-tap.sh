#!/bin/sh
# Run one reviewed fresh-database SQL file as TAP on the exact loopback target.
set -eu

fail() {
  printf '%s\n' "# fresh-database-tap: $1" >&2
  exit 64
}

[ "$#" -eq 1 ] || fail "expected exactly one SQL file"

sql_file=$1
repo_root=$(cd "$(/usr/bin/dirname "$0")/../.." && /bin/pwd -P) || fail "repository root does not resolve"
pack_dir=$repo_root/.tmp/fresh-database-testpack-20260908-a2-downfix
case "$sql_file" in
  "$pack_dir/0152-scope-foundation-82.sql") expected_sha=fdce9778f480989b26fa1e6402a5109d37687d5a908ec854841acc154c6ea329 ;;
  "$pack_dir/0153-stock-ledger-40.sql") expected_sha=78867180233ccb25aa54055fb847a5287ad2db9bcbfc4b101240dcdc855cd929 ;;
  "$pack_dir/0152-scope-foundation-down-20.sql") expected_sha=ec61b3973d0c29f548815c4ece56af8e619ea694dfd2caaae04ddaff159024c9 ;;
  "$pack_dir/0153-stock-ledger-down-7.sql") expected_sha=5b8f2fffd4ef155b40de6af0dd1156ed1a1bf68ebe908a30a0310d661f86574f ;;
  *) fail "SQL file is outside the reviewed test pack" ;;
esac

[ -f "$sql_file" ] && [ ! -L "$sql_file" ] || fail "SQL file must be a regular non-symlink"
[ "$(cd "$(/usr/bin/dirname "$sql_file")" && /bin/pwd -P)" = "$pack_dir" ] || fail "test-pack path does not resolve exactly"
[ "$(/usr/bin/stat -f '%Lp:%u:%l' "$sql_file")" = "600:$(/usr/bin/id -u):1" ] || \
  fail "SQL file must be mode 0600, caller-owned, and single-linked"
actual_sha=$(/usr/bin/shasum -a 256 "$sql_file")
[ "${actual_sha%% *}" = "$expected_sha" ] || fail "SQL file digest does not match the reviewed package"

pass_file=${PGPASSFILE-}
case "$pass_file" in
  /*) ;;
  *) fail "PGPASSFILE must be an absolute path" ;;
esac
[ -f "$pass_file" ] && [ ! -L "$pass_file" ] || fail "PGPASSFILE must be a regular non-symlink"
[ "$(/usr/bin/stat -f '%Lp:%u:%l' "$pass_file")" = "600:$(/usr/bin/id -u):1" ] || \
  fail "PGPASSFILE must be mode 0600, caller-owned, and single-linked"

system_identifier=${FRESH_DATABASE_SYSTEM_IDENTIFIER-}
case "$system_identifier" in
  '' | *[!0-9]*) fail "fresh database system identifier must be decimal digits" ;;
esac
data_directory=${FRESH_DATABASE_DATA_DIRECTORY-}
case "$data_directory" in
  /*) ;;
  *) fail "fresh database data directory must be absolute" ;;
esac

identity_sql="select 1 / ((current_database() = 'postgres' and current_user = 'postgres' and current_setting('server_version_num')::integer between 170000 and 179999 and current_setting('data_directory') = :'fresh_data_directory' and inet_server_port() = 5432 and system_identifier::text = :'fresh_system_identifier')::integer) from pg_catalog.pg_control_system()"

exec /usr/bin/env -i LC_ALL=C PGPASSFILE="$pass_file" \
  /opt/homebrew/bin/psql -XAtq -v ON_ERROR_STOP=1 \
  -v fresh_system_identifier="$system_identifier" -v fresh_data_directory="$data_directory" -w \
  -h 127.0.0.1 -p 58422 -U postgres -d postgres \
  -c '\o /dev/null' -c "$identity_sql" -c '\o' -f "$sql_file"
