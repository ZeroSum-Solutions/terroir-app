#!/usr/bin/env bash
set -u

decision_record='2026-09-10-owner-decision-record.md'
architecture='docs/ARCHITECTURE.md'
authority_files=(AGENTS.md README.md "$architecture")
failed=0

print_paragraph_violations() {
  local file=$1
  awk -v file="$file" '
    BEGIN {
      RS = ""
      found = 0
    }
    {
      # Split each blank-line paragraph further on markdown list items so that
      # a superseded marker in one bullet cannot shield a sibling bullet.
      block = $0
      gsub(/\n[-*] /, "\001&", block)
      n = split(block, parts, "\001")
      for (i = 1; i <= n; i++) {
      paragraph = tolower(parts[i])
      if (paragraph ~ /(restaurants|memberships|pilot_businesses|pilot_venues|actor_grants|restaurant_id|0151)/ &&
          paragraph ~ /(canonical|current tenancy|source of truth)/ &&
          paragraph !~ /superseded/) {
        first_line = $0
        sub(/\n.*/, "", first_line)
        printf "FAIL %s: legacy tenancy claim paragraph lacks superseded annotation (first line: %s)\n", file, first_line
        found = 1
      }
      }
    }
    END {
      exit found ? 0 : 1
    }
  ' "$file"
}

check_authority_file() {
  local file=$1
  local file_failed=0
  local marker

  if [[ ! -f "$file" ]]; then
    printf 'FAIL %s: file is missing\n' "$file"
    failed=1
    return
  fi

  for marker in "$decision_record" '0152' '0153' 'scope_grants'; do
    if ! grep -Fq "$marker" "$file"; then
      printf 'FAIL %s: required string is missing: %s\n' "$file" "$marker"
      file_failed=1
    fi
  done

  if print_paragraph_violations "$file"; then
    file_failed=1
  fi

  if (( file_failed == 0 )); then
    printf 'PASS %s: required authority strings and paragraph claims\n' "$file"
  else
    failed=1
  fi
}

for file in "${authority_files[@]}"; do
  check_authority_file "$file"
done

if [[ ! -f app_spec.txt ]]; then
  printf 'FAIL app_spec.txt: file is missing\n'
  failed=1
elif awk -v app_spec='app_spec.txt' -v decision_record="$decision_record" '
  index($0, app_spec) && index($0, decision_record) { found = 1 }
  END { exit found ? 0 : 1 }
' "$architecture"; then
  printf 'PASS app_spec.txt: exception applies; %s contains a line with app_spec.txt and %s\n' "$architecture" "$decision_record"
else
  printf 'FAIL app_spec.txt: exception applies, but %s lacks a line with app_spec.txt and %s\n' "$architecture" "$decision_record"
  failed=1
fi

if (( failed == 0 )); then
  printf 'PASS authority documents\n'
else
  printf 'FAIL authority documents\n'
fi

exit "$failed"
