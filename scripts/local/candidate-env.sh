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
# The private demo opt-in is the one way a provider key crosses this wrapper, and only
# for its own start command. Any other command with the opt-in set is refused, never stripped.
demo_env=()
if [ -n "${TERROIR_PRIVATE_DEMO_MODEL:-}" ]; then
  if [ "$TERROIR_PRIVATE_DEMO_MODEL" != "deepseek" ] || [ "${1:-}" != "node" ] || [ "${2:-}" != "scripts/local/serve-private.mjs" ]; then
    echo "REFUSING: the private demo opt-in is only for 'node scripts/local/serve-private.mjs'." >&2
    exit 2
  fi
  demo_env=(TERROIR_PRIVATE_DEMO_MODEL=deepseek)
  for name in DEEPSEEK_API_KEY TERROIR_DEMO_VENUES TERROIR_DEMO_LEDGER; do
    if [ -n "${!name:-}" ]; then demo_env+=("$name=${!name}"); fi
  done
fi
exec env -i \
  ${demo_env[@]+"${demo_env[@]}"} \
  HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  LANG="${LANG:-en_US.UTF-8}" ${CI:+CI=1} \
  ${agent_model:+TERROIR_AGENT_MODEL=guided-demo} \
  ${password_reset:+TERROIR_PASSWORD_RESET=on} \
  NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
  PUPPETEER_SKIP_DOWNLOAD=1 \
  bash --noprofile --norc -c 'set -euo pipefail; node scripts/local/candidate-target.mjs clean; exec -- "$@"' candidate-env "$@"
