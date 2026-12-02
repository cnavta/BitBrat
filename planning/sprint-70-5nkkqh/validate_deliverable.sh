#!/usr/bin/env bash
# Sprint 70 (sprint-70-5nkkqh) deliverable validation: Event-Driven Tool Discovery Foundation
#
# Usage (from the repository/worktree root):
#   planning/sprint-70-5nkkqh/validate_deliverable.sh            # full validation (includes full jest run)
#   planning/sprint-70-5nkkqh/validate_deliverable.sh --quick    # skip the full jest run
#
# Exits non-zero if any check fails. Makes no changes to the repository or any environment.
# Staging end-to-end validation (BL-010) is manual and recorded in verification-report.md.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
QUICK=false
[[ "${1:-}" == "--quick" ]] && QUICK=true

PASSED=0
FAILED=0
WARNINGS=0
pass() { echo "✅ PASS: $1"; PASSED=$((PASSED + 1)); }
fail() { echo "❌ FAIL: $1"; FAILED=$((FAILED + 1)); }
warn() { echo "⚠️  WARN: $1"; WARNINGS=$((WARNINGS + 1)); }

# run <description> <command...> : runs a command quietly, keeps the log on failure
run() {
  local desc="$1"; shift
  local log; log="$(mktemp -t sprint70-validate.XXXXXX)"
  if "$@" >"$log" 2>&1; then
    pass "$desc"
    rm -f "$log"
  else
    fail "$desc (log: $log)"
    tail -20 "$log" | sed 's/^/    /'
  fi
}

# require_grep <description> <pattern> <file> : fixed-string presence check
require_grep() {
  if grep -qF -- "$2" "$3" 2>/dev/null; then pass "$1"; else fail "$1 ($3 lacks: $2)"; fi
}

echo "🔍 Sprint 70 validation (root: $ROOT)"
echo

echo "📁 Artifacts"
for f in \
  planning/sprint-70-5nkkqh/execution-plan.md \
  planning/sprint-70-5nkkqh/backlog.yaml \
  planning/sprint-70-5nkkqh/request-log.md \
  planning/sprint-70-5nkkqh/README.md \
  migrations/033-add-tool-registry-origin-server-index.sql \
  migrations/034-create-bit-registry.sql \
  documentation/schemas/bit-lifecycle-event.v1.json \
  src/apps/tool-orchestrator-service/modules/lifecycle/bit-lifecycle-coordinator.ts; do
  if [[ -f "$f" ]]; then pass "exists: $f"; else fail "missing: $f"; fi
done
echo

echo "📜 Contracts"
for c in INTERNAL_BIT_STARTED_V1 INTERNAL_BIT_STOPPED_V1 INTERNAL_BIT_RESTARTED_V1 INTERNAL_BIT_HEARTBEAT_V1; do
  require_grep "events.ts exports $c" "export const $c" src/types/events.ts
done
require_grep "events.ts exports isBitLifecycleEventV1 function" "export function isBitLifecycleEventV1" src/types/events.ts
require_grep "manifest: bit.lifecycle.events.enabled" '"key": "bit.lifecycle.events.enabled"' src/common/feature-flags.manifest.json
require_grep "manifest: tool.lifecycle.discovery.enabled" '"key": "tool.lifecycle.discovery.enabled"' src/common/feature-flags.manifest.json
require_grep "architecture.yaml registers internal.bit.started.v1" "internal.bit.started.v1:" architecture.yaml
require_grep "architecture.yaml registers internal.bit.stopped.v1" "internal.bit.stopped.v1:" architecture.yaml
require_grep "topic catalog documents lifecycle topics" "## Platform Lifecycle Topics" documentation/reference/topic-catalog.md
require_grep "guide documents lifecycle discovery" "## Tool Discovery & Bit Lifecycle" documentation/guides/tool-orchestrator.md
if grep -qE '^\s*-\s*(ENABLE_BIT_LIFECYCLE_EVENTS|ENABLE_LIFECYCLE_TOOL_DISCOVERY)\b' architecture.yaml; then
  fail "lifecycle flags must NOT be listed under architecture.yaml env (listed keys are required)"
else
  pass "lifecycle flags are not required env keys"
fi
if node -e "JSON.parse(require('fs').readFileSync('documentation/schemas/bit-lifecycle-event.v1.json','utf8'))" 2>/dev/null; then
  pass "bit-lifecycle-event.v1.json is valid JSON"
else
  fail "bit-lifecycle-event.v1.json is not valid JSON"
fi
if node -e "const y=require('js-yaml');const d=y.load(require('fs').readFileSync('planning/sprint-70-5nkkqh/backlog.yaml','utf8'));const bad=d.items.filter(i=>!['todo','in-progress','blocked','done','deferred','cancelled'].includes(i.status));process.exit(bad.length?1:0)" 2>/dev/null; then
  pass "backlog.yaml parses with valid statuses"
else
  fail "backlog.yaml invalid"
fi
echo

echo "🛠  Build and static checks"
run "TypeScript compiles (npm run build)" npm run -s build
run "architecture.yaml validates (brat config validate)" npm run -s brat -- config validate
LINT_FILES=(
  src/common/persistence/postgres-store.ts
  src/common/persistence/interfaces.ts
  src/common/base-server.ts
  src/common/feature-flags.ts
  src/types/events.ts
  src/apps/tool-orchestrator-service.ts
  src/apps/tool-orchestrator-service/modules/lifecycle
  src/apps/tool-orchestrator-service/modules/types/tool-registry-document.ts
  src/common/persistence/__tests__/nested-path-query.test.ts
  src/types/__tests__/bit-lifecycle-events.test.ts
  src/common/__tests__/feature-flags-lifecycle.test.ts
  src/common/__tests__/base-server-lifecycle-events.test.ts
  src/common/__tests__/on-message-ack-guard.test.ts
  src/apps/api-gateway.ts
  src/apps/tool-gateway.ts
  src/apps/tool-orchestrator-service/__tests__/bit-lifecycle.test.ts
  src/apps/tool-orchestrator-service/__tests__/bit-lifecycle-dual-path.test.ts
  src/apps/tool-orchestrator-service/__tests__/mcp-servable-tools.test.ts
  src/services/llm-bot/tools/registry.ts
  src/services/llm-bot/tools/__tests__/registry.test.ts
)
run "ESLint on Sprint 70 files" npx eslint "${LINT_FILES[@]}"
echo

echo "🧪 Tests"
run "Sprint 70 targeted suites" npx jest \
  src/common/persistence/__tests__/nested-path-query.test.ts \
  src/common/persistence/__tests__/postgres-store.test.ts \
  src/types/__tests__/bit-lifecycle-events.test.ts \
  src/common/__tests__/feature-flags-lifecycle.test.ts \
  src/common/feature-flags.test.ts \
  src/common/__tests__/base-server-lifecycle-events.test.ts \
  src/common/__tests__/on-message-ack-guard.test.ts \
  src/common/__tests__/base-server-mcp-registration.test.ts \
  src/apps/tool-orchestrator-service/__tests__/bit-lifecycle.test.ts \
  src/apps/tool-orchestrator-service/__tests__/bit-lifecycle-dual-path.test.ts \
  src/apps/tool-orchestrator-service/modules/lifecycle \
  src/apps/tool-orchestrator-service/__tests__/mcp-servable-tools.test.ts \
  src/services/llm-bot/tools/__tests__/registry.test.ts \
  src/apps/tool-orchestrator-service.test.ts
if $QUICK; then
  warn "full jest run skipped (--quick)"
else
  run "Full test suite (npx jest)" npx jest --maxWorkers=4
fi
echo

# Known pre-existing issue: agent-dev-e2e.test.ts provisions real contexts into the repo during jest.
if ! git diff --quiet -- .brat/ephemeral-contexts.yaml 2>/dev/null; then
  warn ".brat/ephemeral-contexts.yaml modified (agent-dev e2e test residue); restore with: git restore .brat/ephemeral-contexts.yaml"
fi

echo "──────────────────────────────────────────"
echo "Passed: $PASSED  Failed: $FAILED  Warnings: $WARNINGS"
if (( FAILED > 0 )); then
  echo "❌ Sprint 70 validation FAILED"
  exit 1
fi
echo "✅ Sprint 70 validation PASSED"
