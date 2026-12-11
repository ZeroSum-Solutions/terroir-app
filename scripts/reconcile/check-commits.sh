#!/bin/bash
# Usage: check-commits.sh <base-sha>. Every commit after <base> must have a conventional subject.
set -u
base=${1:?base sha required}
pat='^(feat|fix|refactor|docs|test|chore|perf|ci)(\([a-z0-9._-]+\))?!?: .+'
bad=0
while IFS= read -r line; do
  sha=${line%% *}; subj=${line#* }
  if [[ "$subj" =~ $pat ]]; then echo "OK   $sha $subj"; else echo "FAIL $sha $subj"; bad=1; fi
done < <(git log --format='%h %s' "$base"..HEAD)
[ $bad -eq 0 ] && echo "PASS conventional commits since $base" || exit 1
