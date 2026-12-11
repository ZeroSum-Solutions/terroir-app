#!/usr/bin/env bash
# Use for admitted candidate commands. Deliberately forward no provider variables.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
if [ "$#" -eq 0 ]; then
  echo "usage: bash scripts/local/candidate-env.sh <admitted command> [args]" >&2
  exit 2
fi
exec env -i \
  HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  LANG="${LANG:-en_US.UTF-8}" ${CI:+CI=1} \
  NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
  PUPPETEER_SKIP_DOWNLOAD=1 \
  bash --noprofile --norc -c 'set -euo pipefail; node scripts/local/candidate-target.mjs clean; exec "$@"' candidate-env "$@"
