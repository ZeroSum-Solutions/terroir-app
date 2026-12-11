#!/usr/bin/env bash

set -uo pipefail

violations=0
live_screenshots=0

for output in .next test-results; do
  if [[ -e "$output" ]]; then
    printf 'violation: ignored build output exists: %s/\n' "$output"
    violations=1
  fi
done

if [[ -e scripts/audit/v2-scratch ]]; then
  printf 'violation: scripts/audit/v2-scratch still exists\n'
  violations=1
fi

tracked_screenshots="$(git ls-files docs/screenshots)"
corpus_files=()
while IFS= read -r source; do
  [[ -n "$source" && -f "$source" ]] || continue
  corpus_files+=("$source")
done < <(git ls-files | grep -v '/_archive/' | grep -v '^docs/screenshots/')

while IFS= read -r screenshot; do
  [[ -n "$screenshot" ]] || continue

  case "$screenshot" in
    docs/screenshots/_archive/*)
      continue
      ;;
  esac

  if [[ ! -f "$screenshot" ]]; then
    archived="docs/screenshots/_archive/${screenshot#docs/screenshots/}"
    if [[ -f "$archived" ]]; then
      continue
    fi
    printf 'violation: tracked screenshot is missing without an archive counterpart: %s\n' "$screenshot"
    violations=1
    continue
  fi

  live_screenshots=$((live_screenshots + 1))

  if ((${#corpus_files[@]} > 0)) &&
    LC_ALL=C grep -IqF -- "$screenshot" "${corpus_files[@]}"; then
    continue
  fi

  basename="${screenshot##*/}"
  basename_count="$(
    printf '%s\n' "$tracked_screenshots" |
      awk -F/ -v target="$basename" '$NF == target { count++ } END { print count + 0 }'
  )"
  escaped_basename="$(
    printf '%s\n' "$basename" |
      sed 's/[][(){}.^$*+?|\\/]/\\&/g'
  )"

  if [[ "$basename_count" -eq 1 ]] &&
    ((${#corpus_files[@]} > 0)) &&
    LC_ALL=C grep -IqE -- "(^|[[:space:]\"'()/\`])${escaped_basename}($|[[:space:]\"'(),\`]|\\.[^[:alnum:]])" "${corpus_files[@]}"; then
    continue
  fi

  printf 'violation: unreferenced tracked screenshot: %s\n' "$screenshot"
  violations=1
done <<<"$tracked_screenshots"

if [[ "$violations" -ne 0 ]]; then
  exit 1
fi

printf 'check-strays: clean (%s referenced live screenshots)\n' "$live_screenshots"
