#!/usr/bin/env bash
set -euo pipefail
mcp_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$mcp_root/launch.sh" registry
