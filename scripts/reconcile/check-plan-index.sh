#!/usr/bin/env bash
set -u

script_dir=${BASH_SOURCE[0]%/*}
cd "$script_dir/../.." || exit 1

index=docs/plans/INDEX.md
violations=0
actual=()
listed=()

if [[ ! -f "$index" ]]; then
  printf 'VIOLATION: missing %s\n' "$index"
  exit 1
fi

while IFS= read -r path; do
  actual+=("$path")
done < <(find docs/plans -mindepth 1 -maxdepth 1 ! -name _archive -print)

in_current=0
while IFS= read -r line; do
  if [[ "$line" == '## Current set' ]]; then
    in_current=1
    continue
  fi
  if (( in_current )) && [[ "$line" == '## '* ]]; then
    break
  fi
  if (( in_current )) && [[ "$line" =~ ^\|[[:space:]](docs/plans/[^[:space:]\|]+)[[:space:]]\| ]]; then
    listed+=("${BASH_REMATCH[1]}")
  fi
done < "$index"

contains() {
  local wanted=$1
  shift
  local candidate
  for candidate in "$@"; do
    [[ "$candidate" == "$wanted" ]] && return 0
  done
  return 1
}

for path in "${actual[@]}"; do
  if ! contains "$path" "${listed[@]}"; then
    printf 'VIOLATION: present but absent from Current set table: %s\n' "$path"
    violations=$((violations + 1))
  fi
done

for path in "${listed[@]}"; do
  if [[ ! -e "$path" ]]; then
    printf 'VIOLATION: listed path does not exist: %s\n' "$path"
    violations=$((violations + 1))
  elif ! contains "$path" "${actual[@]}"; then
    printf 'VIOLATION: listed path is not a direct docs/plans entry: %s\n' "$path"
    violations=$((violations + 1))
  fi
done

if (( violations > 0 )); then
  printf 'Plan index FAILED: %d violation(s).\n' "$violations"
  exit 1
fi

printf 'Plan index OK: %d entries listed and present.\n' "${#actual[@]}"
