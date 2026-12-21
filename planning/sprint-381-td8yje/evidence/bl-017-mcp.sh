#!/bin/sh
# Usage: s381-mcp.sh <tool|--list> [json-args] [path]
TOOL="$1"; ARGS="${2:-}"; [ -z "$ARGS" ] && ARGS='{}'
B64=$(printf '%s' "$ARGS" | base64 | tr -d '\n')
exec /usr/bin/ssh -o ControlMaster=no -o ConnectionAttempts=5 root@staging.bitbrat.lan "docker exec -i -w /workspace bitbrat-staging-tool-orchestrator-1 node - $TOOL $B64 $3" < "$(dirname "$0")/bl-017-mcp-call.cjs"
