#!/usr/bin/env bash

set -u

plans_dir="docs/plans"
archived_camera_prd="$plans_dir/_archive/2026-08-21-camera-first-personal-cellar-prd.md"
status_pattern='^\*\*Status:\*\* GOVERNING'
banner_pattern='SUPERSEDED — see'

matches=()
governing_files=()
violations=0

while IFS= read -r -d '' file; do
  matches+=("$file")
  if grep -q "$status_pattern" "$file"; then
    governing_files+=("$file")
  fi
done < <(find "$plans_dir" -type f \( -name '*prd*.md' -o -name '*completion-spec*.md' \) ! -path '*/_archive/*' -print0)

if (( ${#governing_files[@]} == 1 )); then
  printf 'GOVERNING: %s\n' "${governing_files[0]}"
elif (( ${#governing_files[@]} == 0 )); then
  printf 'VIOLATION: %s: expected exactly one GOVERNING PRD; found 0\n' "$plans_dir"
  violations=$((violations + 1))
else
  for file in "${governing_files[@]}"; do
    printf 'VIOLATION: %s: GOVERNING status is not unique\n' "$file"
    violations=$((violations + 1))
  done
fi

for file in "${matches[@]}"; do
  if grep -q "$status_pattern" "$file"; then
    continue
  fi
  if ! grep -q "$banner_pattern" "$file"; then
    printf 'VIOLATION: %s: missing SUPERSEDED — see banner\n' "$file"
    violations=$((violations + 1))
  fi
done

if grep -q "$banner_pattern" "$archived_camera_prd" 2>/dev/null; then
  printf 'ARCHIVED CAMERA-FIRST: banner present: %s\n' "$archived_camera_prd"
else
  printf 'ARCHIVED CAMERA-FIRST: banner missing (non-failing): %s\n' "$archived_camera_prd"
fi

if (( violations > 0 )); then
  exit 1
fi

exit 0
