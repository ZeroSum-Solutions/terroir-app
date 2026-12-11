#!/usr/bin/env bash
# PLAN.md section 8: pass only when at least one completed, successful
# rebuild-source.yml run exists for HEAD (or the commit given as $1). No run,
# a pending run, or a failed run all fail. A CANCELLED run (a newer push or a
# manual cancel) is neither: it is ignored, so it cannot block a commit that a
# later run on the same SHA proved. A SHA whose only runs were cancelled still
# fails (success < 1). All run pages are read. Read-only: gh api GET.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
workflow="rebuild-source.yml"
sha="$(git rev-parse --verify --quiet "${1:-HEAD}^{commit}")" || { echo "ci-commit-check: ${1:-HEAD} is not a commit" >&2; exit 2; }
remote="$(git remote get-url origin)"
repo="$(printf '%s\n' "$remote" | sed -E 's#^.*github\.com[:/]##; s#/$##; s#\.git$##')"
case "$repo" in
  */*/*|*[!A-Za-z0-9._/-]*|/*|*/|"") repo="" ;;
  */*) ;;
  *) repo="" ;;
esac
[ -n "$repo" ] || { echo "ci-commit-check: cannot read owner/repo from origin" >&2; exit 2; }

runs="$(gh api --paginate -X GET "repos/$repo/actions/workflows/$workflow/runs" -f head_sha="$sha" -f per_page=100 \
  --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion // "none")"')" || {
  echo "ci-commit-check FAILED: could not list $workflow runs for $sha" >&2; exit 1; }

total=0 success=0 pending=0 failed=0 cancelled=0
while read -r id status conclusion; do
  [ -n "${id:-}" ] || continue
  total=$((total + 1))
  if [ "$status" != "completed" ]; then pending=$((pending + 1))
  elif [ "$conclusion" = "success" ]; then success=$((success + 1))
  elif [ "$conclusion" = "cancelled" ]; then cancelled=$((cancelled + 1))
  else failed=$((failed + 1)); fi
done <<< "$runs"

line="$workflow at ${sha:0:12}: runs $total, success $success, cancelled $cancelled (ignored), pending $pending, failed $failed"
if [ "$total" -eq 0 ] || [ "$pending" -gt 0 ] || [ "$failed" -gt 0 ] || [ "$success" -lt 1 ]; then
  echo "ci-commit-check FAILED $line" >&2
  exit 1
fi
echo "ci-commit-check ok $line"
