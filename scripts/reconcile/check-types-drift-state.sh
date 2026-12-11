#!/usr/bin/env bash
set -euo pipefail

spec="docs/plans/2026-09-10-reconcile-and-clean-spec.md"
types="src/types/database.ts"
architecture="docs/ARCHITECTURE.md"

row="$(grep '^| Candidate-stack type generation ' "$spec" || true)"

if grep -q 'Admitted for this run\.\*\*' <<<"$row" &&
  ! grep -q 'not exercised' <<<"$row"; then
  echo "Branch applied: admitted and exercised; checking generated types."

  missing=0
  for required in scope_grants tenants stock_operations; do
    if ! grep -q "$required" "$types"; then
      echo "Missing from $types: $required" >&2
      missing=1
    fi
  done

  if ((missing)); then
    exit 1
  fi

  echo "PASS: generated types contain the required canonical objects."
  exit 0
fi

if grep -q 'not exercised' <<<"$row"; then
  reason="admitted but not exercised"
else
  reason="not admitted"
fi
echo "Branch applied: known drift ($reason); checking architecture documentation."

if ! grep -q '^## Known drift' "$architecture"; then
  echo "Missing from $architecture: ## Known drift" >&2
  exit 1
fi

known_drift="$({
  awk '
    /^## Known drift/ { in_section = 1; next }
    in_section && /^## / { exit }
    in_section { print }
  ' "$architecture"
})"

missing=0
for required in scope_grants tenants stock_operations fresh-database-types-run.py fresh-database-types-admission-v1; do
  if ! grep -q "$required" <<<"$known_drift"; then
    echo "Missing from $architecture Known drift section: $required" >&2
    missing=1
  fi
done

if ((missing)); then
  exit 1
fi

echo "PASS: known drift and its controlled closure path are documented."
