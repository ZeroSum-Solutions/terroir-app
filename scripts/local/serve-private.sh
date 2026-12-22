#!/usr/bin/env bash
# Private production-mode entry: same clean environment as dev-local.sh.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
exec bash scripts/local/candidate-env.sh node scripts/local/serve-private.mjs "$@"
