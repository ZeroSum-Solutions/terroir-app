#!/usr/bin/env bash
# Use for admitted candidate commands. Deliberately forward no provider variables.
set -euo pipefail
unset CDPATH
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
if [ "$#" -eq 0 ]; then
  echo "usage: bash scripts/local/candidate-env.sh <admitted command> [args]" >&2
  exit 2
fi
# A mise shim injects __MISE_* variables into every node it starts, which the
# clean-environment check rejects. Put the real node directory just before the
# first PATH entry that holds a node, so it beats the shim while earlier entries
# (a test's stand-in tools, for one) keep their place.
if command -v mise >/dev/null 2>&1; then
  real_node="$(mise which node 2>/dev/null || true)"
  if [ -n "$real_node" ] && [ -f "$real_node" ] && [ -x "$real_node" ]; then
    real_dir="$(dirname "$real_node")"
    ordered=""
    placed=""
    IFS=: read -r -a entries <<< "$PATH"
    for entry in "${entries[@]}"; do
      if [ -z "$placed" ] && [ -n "$entry" ] && [ -x "$entry/node" ]; then
        ordered="${ordered:+$ordered:}$real_dir"
        placed=1
      fi
      ordered="${ordered:+$ordered:}$entry"
    done
    if [ -z "$placed" ]; then ordered="$real_dir${ordered:+:$ordered}"; fi
    PATH="$ordered"
  fi
fi
agent_model=""
if [ "${TERROIR_AGENT_MODEL:-}" = "guided-demo" ]; then
  agent_model="guided-demo"
fi
password_reset=""
if [ "${TERROIR_PASSWORD_RESET:-}" = "on" ]; then
  password_reset="on"
fi
# Made-up data is for a person's own development server. CI and every other command are told no, and never quietly given the real app.
pilot_fakes=""
if [ "${TERROIR_PILOT_FAKES:-}" = "on" ]; then
  if [ -n "${CI:-}" ] || [ "$*" != "node scripts/local/dev-local.mjs" ]; then
    echo "REFUSING: TERROIR_PILOT_FAKES is for scripts/local/dev-local.sh only, and never for CI." >&2
    exit 1
  fi
  pilot_fakes="on"
fi
exec env -i \
  HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  LANG="${LANG:-en_US.UTF-8}" ${CI:+CI=1} \
  ${agent_model:+TERROIR_AGENT_MODEL=guided-demo} \
  ${password_reset:+TERROIR_PASSWORD_RESET=on} \
  ${pilot_fakes:+TERROIR_PILOT_FAKES=on} \
  NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
  PUPPETEER_SKIP_DOWNLOAD=1 \
  bash --noprofile --norc -c 'set -euo pipefail; node scripts/local/candidate-target.mjs clean; exec -- "$@"' candidate-env "$@"
