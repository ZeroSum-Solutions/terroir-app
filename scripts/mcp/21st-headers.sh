#!/usr/bin/env bash
set -euo pipefail
mcp_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
node_runtime="${TERROIR_MCP_NODE:-$HOME/.nvm/versions/node/v24.18.0/bin/node}"
exec "$node_runtime" "$mcp_root/21st-headers.mjs"
