#!/bin/bash
# Verifies the rebuild scope ledger has not shrunk: 68 outcome rows, 35 required-release rows.
# Counts by the file's own columns (header: id,original_phase,outcome,...); required-release = original_phase R.
set -u
f="$(git rev-parse --show-toplevel)/docs/plans/2026-09-05-terroir-rebuild/scope.csv"
rows=$(awk -F, 'NR>1 && NF>0' "$f" | wc -l | tr -d ' ')
req=$(awk -F, 'NR>1 && $2=="R"' "$f" | wc -l | tr -d ' ')
echo "scope.csv outcome rows=$rows required-release rows=$req"
if [ "$rows" -ne 68 ] || [ "$req" -ne 35 ]; then echo "FAIL: expected 68/35"; exit 1; fi
echo "PASS scope counts"
