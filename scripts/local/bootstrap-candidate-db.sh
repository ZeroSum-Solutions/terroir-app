#!/usr/bin/env bash
# Clean bootstrap of the local candidate database (PLAN.md Phase 0).
# Applies every migration with psql -1 and its history row; see scripts/db/bootstrap.mjs.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
exec bash scripts/local/candidate-env.sh node scripts/db/bootstrap.mjs "$@"
