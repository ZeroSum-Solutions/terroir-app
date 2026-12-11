#!/usr/bin/env bash
set -euo pipefail
mcp_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Node 24 supports the packet's audited TypeScript adapter without a transpiler.
node_runtime="${TERROIR_MCP_NODE:-$HOME/.nvm/versions/node/v24.18.0/bin/node}"
exec "$node_runtime" "$mcp_root/launch.mjs" "$@"
