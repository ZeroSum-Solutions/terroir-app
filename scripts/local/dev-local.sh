#!/usr/bin/env bash
# Candidate dev entry: strips ambient provider credentials and forbids dotenv.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
exec bash scripts/local/candidate-env.sh node scripts/local/dev-local.mjs "$@"
