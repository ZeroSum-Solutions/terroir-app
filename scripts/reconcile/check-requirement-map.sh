#!/usr/bin/env bash

set -u

LC_ALL=C
export LC_ALL

script_dir=${BASH_SOURCE[0]%/*}
cd "$script_dir/../.." || exit 1

ledger="docs/plans/2026-09-10-reconciliation-ledger.md"
scope="docs/plans/2026-09-05-terroir-rebuild/scope.csv"
sources=(
  "docs/plans/2026-08-30-terroir-product-prd.md"
  "docs/plans/2026-08-24-visual-wine-platform-prd.md"
  "docs/plans/2026-08-24-visual-wine-platform-spec-list.md"
)
pattern='VWP-FR-[0-9]+|SCAN-[0-9]+|CELLAR-[0-9]+|LIST-[0-9]+'

violations=0
mapped=0
in_scope=0
deferred=0
superseded=0

if [[ ! -f "$ledger" ]]; then
  printf 'VIOLATION: missing ledger: %s\n' "$ledger"
  exit 1
fi

if [[ ! -f "$scope" ]]; then
  printf 'VIOLATION: missing scope authority: %s\n' "$scope"
  exit 1
fi

for source in "${sources[@]}"; do
  if [[ ! -f "$source" ]]; then
    printf 'VIOLATION: missing requirement source: %s\n' "$source"
    violations=$((violations + 1))
  fi
done

if (( violations > 0 )); then
  exit 1
fi

temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/terroir-requirement-map.XXXXXX") || exit 1
ids_file="$temp_dir/ids"
scope_ids_file="$temp_dir/scope-ids"
decision_violations_file="$temp_dir/decision-violations"

cleanup() {
  rm -f "$ids_file" "$scope_ids_file" "$decision_violations_file"
  rmdir "$temp_dir" 2>/dev/null || true
}
trap cleanup EXIT

grep -ohE "$pattern" "${sources[@]}" | sort -u > "$ids_file"
awk -F, 'NR > 1 { sub(/\r$/, "", $1); print $1 }' "$scope" | sort -u > "$scope_ids_file"

ids_found=$(awk 'END { print NR + 0 }' "$ids_file")

while IFS= read -r requirement_id; do
  row_count=$(grep -Ec "^\|[[:space:]]*${requirement_id}[[:space:]]*\|" "$ledger")

  if (( row_count == 0 )); then
    printf 'VIOLATION: %s has no Requirement-id map row\n' "$requirement_id"
    violations=$((violations + 1))
    continue
  fi

  if (( row_count > 1 )); then
    printf 'VIOLATION: %s has %d Requirement-id map rows; expected 1\n' "$requirement_id" "$row_count"
    violations=$((violations + 1))
    continue
  fi

  row=$(grep -E "^\|[[:space:]]*${requirement_id}[[:space:]]*\|" "$ledger")
  disposition=$(printf '%s\n' "$row" | awk -F'|' '{ value=$5; gsub(/^[[:space:]]+|[[:space:]]+$/, "", value); print value }')

  case "$disposition" in
    deferred)
      mapped=$((mapped + 1))
      deferred=$((deferred + 1))
      ;;
    superseded)
      mapped=$((mapped + 1))
      superseded=$((superseded + 1))
      ;;
    in-scope\ \(*)
      if ! printf '%s\n' "$disposition" | grep -Eq '^in-scope \(E-[0-9]+(, E-[0-9]+)*\)$'; then
        printf 'VIOLATION: %s has malformed in-scope disposition: %s\n' "$requirement_id" "$disposition"
        violations=$((violations + 1))
        continue
      fi

      mapped=$((mapped + 1))
      in_scope=$((in_scope + 1))
      scope_refs=$(printf '%s\n' "$disposition" | grep -oE 'E-[0-9]+')

      while IFS= read -r scope_id; do
        if ! grep -qx "$scope_id" "$scope_ids_file"; then
          printf 'VIOLATION: %s references missing scope id %s\n' "$requirement_id" "$scope_id"
          violations=$((violations + 1))
        fi
      done <<< "$scope_refs"
      ;;
    *)
      printf 'VIOLATION: %s has invalid disposition: %s\n' "$requirement_id" "$disposition"
      violations=$((violations + 1))
      ;;
  esac
done < "$ids_file"

conflict_rows=$(grep -cE '^\|[[:space:]]*C[0-9]+[[:space:]]*\|' "$ledger")
if (( conflict_rows < 14 )); then
  printf 'VIOLATION: ledger has %d conflict rows; expected at least 14\n' "$conflict_rows"
  violations=$((violations + 1))
fi

pending_status_count=$(awk -F'|' '
  /^\|[[:space:]]*C[0-9]+[[:space:]]*\|/ {
    status=$7
    if (status ~ /_pending_/) count++
  }
  END { print count + 0 }
' "$ledger")

if (( pending_status_count > 0 )); then
  awk -F'|' '
    /^\|[[:space:]]*C[0-9]+[[:space:]]*\|/ {
      id=$2
      status=$7
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", id)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", status)
      if (status ~ /_pending_/) {
        printf "VIOLATION: conflict %s status contains _pending_: %s\n", id, status
      }
    }
  ' "$ledger"
  violations=$((violations + pending_status_count))
fi

awk -F'|' '
  /^\|[[:space:]]*C[0-9]+[[:space:]]*\|/ {
    id=$2
    decision_id=$5
    status=$7
    gsub(/^[[:space:]]+|[[:space:]]+$/, "", id)
    gsub(/^[[:space:]]+|[[:space:]]+$/, "", decision_id)
    gsub(/^[[:space:]]+|[[:space:]]+$/, "", status)
    if (status != "open (owner)" && decision_id !~ /^(L1|D[1-5]|P(6|7|8|9|10)|spec-T[0-9]+)$/) {
      printf "VIOLATION: conflict %s has invalid Decision id for status %s: %s\n", id, status, decision_id
    }
  }
' "$ledger" > "$decision_violations_file"

decision_violation_count=$(awk 'END { print NR + 0 }' "$decision_violations_file")
if (( decision_violation_count > 0 )); then
  while IFS= read -r violation; do
    printf '%s\n' "$violation"
  done < "$decision_violations_file"
  violations=$((violations + decision_violation_count))
fi

printf 'ids found: %d\n' "$ids_found"
printf 'mapped: %d\n' "$mapped"
printf 'in-scope: %d\n' "$in_scope"
printf 'deferred: %d\n' "$deferred"
printf 'superseded: %d\n' "$superseded"
printf 'conflict rows: %d\n' "$conflict_rows"
printf 'violations: %d\n' "$violations"

if (( violations > 0 )); then
  exit 1
fi

exit 0
