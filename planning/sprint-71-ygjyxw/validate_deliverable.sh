#!/usr/bin/env bash
# Sprint 71 (sprint-71-ygjyxw) deliverable validation: Tool Lifecycle Reliability - Heartbeat & Graceful Degradation
#
# Usage (from the repository/worktree root):
#   planning/sprint-71-ygjyxw/validate_deliverable.sh             # verify deps, full validation incl. full jest
#   planning/sprint-71-ygjyxw/validate_deliverable.sh --install   # run `npm ci` first
#   planning/sprint-71-ygjyxw/validate_deliverable.sh --quick     # skip the full jest run
#   NATS_VERIFY_URL=nats://localhost:14222 planning/sprint-71-ygjyxw/validate_deliverable.sh
#       # also run the BL-018/BL-019 stream checks (heartbeat TTL, 7-day max_age, concurrent starts)
#       # against a THROWAWAY NATS 2.11+ server on localhost
#       # (it deletes and re-creates the BITBRAT stream; the script refuses non-localhost URLs)
#
# Exits non-zero if any check fails. Makes no changes to any environment (npm ci only with --install).
#
# AGENTS.md §2.6 steps "start local runtime / health checks / deployment dry-run" are replaced by the
# staging end-to-end validation (BL-016), recorded in verification-report.md:
#   - agent-dev contexts are unreliable (Sprint 70 REQ-005), and
#   - `brat bit deploy --dry-run` is NOT side-effect-free on remote contexts (it still rsyncs hooks and
#     scp's secure files), so it cannot serve as a harmless deploy preview.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
SPRINT=planning/sprint-71-ygjyxw
BASE="${SPRINT_BASE:-53b1966d}"   # sprint branch point (Release 0.52.0)
QUICK=false
INSTALL=false
for arg in "$@"; do
  case "$arg" in
    --quick) QUICK=true ;;
    --install) INSTALL=true ;;
    *) echo "unknown option: $arg"; exit 2 ;;
  esac
done

PASSED=0
FAILED=0
WARNINGS=0
# Any unexpected error outside the checks themselves (e.g. a shell incompatibility) must fail the run,
# never be skipped silently.
trap 'echo "❌ FAIL: unexpected error at line $LINENO: $BASH_COMMAND"; FAILED=$((FAILED + 1))' ERR
pass() { echo "✅ PASS: $1"; PASSED=$((PASSED + 1)); }
fail() { echo "❌ FAIL: $1"; FAILED=$((FAILED + 1)); }
warn() { echo "⚠️  WARN: $1"; WARNINGS=$((WARNINGS + 1)); }

# run <description> <command...> : runs a command quietly, keeps the log on failure
run() {
  local desc="$1"; shift
  local log; log="$(mktemp -t sprint71-validate.XXXXXX)"
  if "$@" >"$log" 2>&1; then
    pass "$desc"
    rm -f "$log"
  else
    fail "$desc (log: $log)"
    tail -25 "$log" | sed 's/^/    /'
  fi
}

# require_grep <description> <fixed-string> <file>
require_grep() {
  if grep -qF -- "$2" "$3" 2>/dev/null; then pass "$1"; else fail "$1 ($3 lacks: $2)"; fi
}

echo "🔍 Sprint 71 validation (root: $ROOT, base: $BASE)"
echo

echo "📦 Dependencies"
if $INSTALL; then
  run "npm ci" npm ci
elif [[ -f node_modules/.package-lock.json && ! package-lock.json -nt node_modules/.package-lock.json ]]; then
  pass "node_modules present and not older than package-lock.json (use --install to reinstall)"
else
  fail "node_modules missing or older than package-lock.json; rerun with --install"
fi
echo

echo "📁 Artifacts"
for f in \
  $SPRINT/execution-plan.md \
  $SPRINT/backlog.yaml \
  $SPRINT/request-log.md \
  $SPRINT/README.md \
  $SPRINT/check-doc-links.js \
  $SPRINT/verify-nats-message-ttl.js \
  $SPRINT/staging-chat-check.js \
  migrations/035-create-tool-execution-metrics.sql \
  documentation/schemas/bit-lifecycle-event.v1.json \
  documentation/schemas/tool-lifecycle-event.v1.json \
  src/common/tool-lifecycle-config.ts \
  src/apps/tool-orchestrator-service/modules/lifecycle/tool-status-policy.ts \
  src/apps/tool-orchestrator-service/modules/lifecycle/heartbeat-monitor.ts \
  src/apps/tool-orchestrator-service/modules/gateway/tool-unavailable-error.ts \
  src/apps/tool-orchestrator-service/modules/registry/tool-event-publisher.ts \
  src/apps/tool-orchestrator-service/modules/metrics/tool-metrics-tracker.ts \
  src/apps/tool-orchestrator-service/modules/metrics/error-categorizer.ts \
  src/apps/tool-orchestrator-service/modules/metrics/metrics-query.ts \
  src/apps/tool-orchestrator-service/modules/registry/registry-tool-schema.ts; do
  if [[ -f "$f" ]]; then pass "exists: $f"; else fail "missing: $f"; fi
done
echo

echo "📜 Contracts"
for c in INTERNAL_BIT_HEARTBEAT_V1 INTERNAL_TOOL_REGISTERED_V1 INTERNAL_TOOL_UPDATED_V1 INTERNAL_TOOL_DEPRECATED_V1 INTERNAL_TOOL_REMOVED_V1; do
  require_grep "events.ts exports $c" "export const $c" src/types/events.ts
done
require_grep "events.ts exports isBitHeartbeatEventV1" "export function isBitHeartbeatEventV1" src/types/events.ts
require_grep "events.ts exports isToolLifecycleEventV1" "export function isToolLifecycleEventV1" src/types/events.ts
for t in internal.bit.heartbeat.v1 internal.tool.registered.v1 internal.tool.updated.v1 internal.tool.deprecated.v1 internal.tool.removed.v1; do
  require_grep "architecture.yaml registers $t" "    $t:" architecture.yaml
  require_grep "topic catalog documents $t" "$t" documentation/reference/topic-catalog.md
done
if node -e "
  const m = require('./src/common/feature-flags.manifest.json');
  const want = ['tool.heartbeat.monitor.enabled','tool.status.enforcement.enabled','tool.lifecycle.events.enabled','tool.execution.metrics.enabled'];
  const bad = want.filter((k) => { const f = m.flags.find((x) => x.key === k); return !f || f.default !== false; });
  if (bad.length) { console.error('missing or not default false: ' + bad.join(', ')); process.exit(1); }
" ; then
  pass "manifest: four Sprint 71 flags present, all default false"
else
  fail "manifest: Sprint 71 flags missing or not default false"
fi
if grep -qE '^\s*-\s*(ENABLE_TOOL_HEARTBEAT_MONITOR|ENABLE_TOOL_STATUS_ENFORCEMENT|ENABLE_TOOL_LIFECYCLE_EVENTS|ENABLE_TOOL_EXECUTION_METRICS|BIT_HEARTBEAT_INTERVAL_MS|BIT_HEARTBEAT_TIMEOUT_MS|HEARTBEAT_CHECK_INTERVAL_MS|TOOL_METRICS_AGGREGATE_INTERVAL_MS|TOOL_METRICS_RETENTION_DAYS)\b' architecture.yaml; then
  fail "Sprint 71 flags/settings must NOT be listed under architecture.yaml env (listed keys are required)"
else
  pass "Sprint 71 flags/settings are not required env keys"
fi
if node -e "
  const Ajv = require('ajv'); const addFormats = require('ajv-formats'); const fs = require('fs');
  const ajv = new Ajv({ strict: false }); addFormats(ajv);
  for (const f of ['bit-lifecycle-event.v1.json', 'tool-lifecycle-event.v1.json']) {
    ajv.compile(JSON.parse(fs.readFileSync('documentation/schemas/' + f, 'utf8')));
  }
"; then
  pass "JSON schemas parse and compile (ajv draft-07)"
else
  fail "JSON schemas invalid"
fi
require_grep "BL-018: heartbeats are published with a message TTL" "heartbeatMessageTtlSeconds(this.heartbeatIntervalMs)" src/common/base-server.ts
require_grep "BL-018: NATS driver sends Nats-TTL" "headers.set('Nats-TTL'" src/services/message-bus/nats-driver.ts
require_grep "BL-018: NATS driver enables allow_msg_ttl lazily" "allow_msg_ttl: true" src/services/message-bus/nats-driver.ts
require_grep "BL-019: NATS driver creates the stream with max_age" "jsm.streams.add({ name: streamName, subjects, max_age: maxAge.nanos })" src/services/message-bus/nats-driver.ts
require_grep "BL-019: NATS driver sets max_age on an existing stream" "jsm.streams.update(STREAM_NAME, { max_age: maxAge.nanos })" src/services/message-bus/nats-driver.ts
require_grep "BL-019: the TTL update also writes max_age (no lost update)" "{ allow_msg_ttl: true, max_age: streamMaxAge().nanos }" src/services/message-bus/nats-driver.ts
require_grep "BL-019: architecture.yaml declares 7-day NATS retention" "retention: 604800" architecture.yaml
require_grep "BL-020/BL-021: registry tools register with their stored schema (arguments pass, LLM sees parameters)" "inputSchema: registryToolInputSchema(tool.inputSchema)" src/apps/tool-orchestrator-service.ts
require_grep "BL-021: stored { jsonSchema } wrapper is unwrapped for MCP clients" "stored.jsonSchema" src/apps/tool-orchestrator-service/modules/registry/registry-tool-schema.ts
require_grep "BL-020: real-SDK argument tests present" "createLinkedPair" src/apps/tool-orchestrator-service/__tests__/mcp-own-tool-arguments.test.ts
require_grep "migration 035 creates tool_execution_metrics idempotently" "CREATE TABLE IF NOT EXISTS tool_execution_metrics" migrations/035-create-tool-execution-metrics.sql
require_grep "migration 035 creates tool_metrics_aggregates idempotently" "CREATE TABLE IF NOT EXISTS tool_metrics_aggregates" migrations/035-create-tool-execution-metrics.sql
if node -e "
  const y = require('js-yaml');
  const d = y.load(require('fs').readFileSync('$SPRINT/backlog.yaml', 'utf8'));
  const ok = ['todo','in-progress','blocked','done','deferred','cancelled'];
  const bad = d.items.filter((i) => !ok.includes(i.status) || (i.status === 'blocked' && !i.blocked_reason)
    || (i.status === 'done' && (!Array.isArray(i.evidence) || i.evidence.length === 0)));
  if (bad.length) { console.error(bad.map((i) => i.id).join(', ')); process.exit(1); }
"; then
  pass "backlog.yaml: valid statuses; blocked items have reasons; done items have evidence"
else
  fail "backlog.yaml invalid"
fi
echo

echo "📚 Documentation"
require_grep "guide documents Sprint 71 reliability" "## Tool Reliability: Heartbeats, Degradation, Status Enforcement, Events, Metrics" documentation/guides/tool-orchestrator.md
# Links broken before Sprint 71 (present at $BASE) are allow-listed and reported as warnings.
run "relative links and anchors resolve (guide, topic catalog, NATS architecture, env var reference, sprint README)" node $SPRINT/check-doc-links.js \
  --allow documentation/guides/tool-orchestrator.md=../reference/tool-registry-schema.md \
  --allow documentation/guides/tool-orchestrator.md=../reference/model-registry-schema.md \
  --allow documentation/guides/tool-orchestrator.md=./mcp-integration.md \
  --allow documentation/guides/tool-orchestrator.md=./rbac-configuration.md \
  --allow documentation/reference/topic-catalog.md=../concepts/messaging-system.md \
  --allow documentation/reference/environment-variables.md=../guides/execution-contexts.md \
  --allow documentation/reference/environment-variables.md=../guides/execution-contexts.md#environment-scaffolding \
  documentation/guides/tool-orchestrator.md documentation/reference/topic-catalog.md \
  documentation/architecture/nats-technical-architecture.md documentation/reference/environment-variables.md \
  $SPRINT/README.md
echo

echo "🛠  Build and static checks"
run "TypeScript compiles (npm run build)" npm run -s build
run "architecture.yaml validates (brat config validate)" npm run -s brat -- config validate
# bash 3.2 compatible (macOS has no mapfile)
LINT_FILES=()
while IFS= read -r f; do
  [[ -n "$f" ]] && LINT_FILES+=("$f")
done < <(git diff --name-only --diff-filter=ACMR "$BASE" -- 'src/*.ts' | sort -u)
if (( ${#LINT_FILES[@]} == 0 )); then
  fail "no TypeScript changes found since $BASE (wrong base?)"
else
  run "ESLint on the ${#LINT_FILES[@]} TypeScript files changed in Sprint 71" npx eslint "${LINT_FILES[@]}"
fi
echo

echo "🧪 Tests"
run "Sprint 71 targeted suites" npx jest \
  src/types/__tests__/tool-lifecycle-events.test.ts \
  src/types/__tests__/bit-lifecycle-events.test.ts \
  src/common/__tests__/feature-flags-sprint71.test.ts \
  src/common/__tests__/feature-flags-lifecycle.test.ts \
  src/common/__tests__/base-server-heartbeat.test.ts \
  src/common/__tests__/base-server-lifecycle-events.test.ts \
  src/common/__tests__/on-message-ack-guard.test.ts \
  src/services/message-bus \
  src/apps/tool-orchestrator-service/modules/lifecycle \
  src/apps/tool-orchestrator-service/modules/gateway \
  src/apps/tool-orchestrator-service/modules/registry \
  src/apps/tool-orchestrator-service/modules/metrics \
  src/apps/tool-orchestrator-service/__tests__ \
  src/apps/tool-orchestrator-service.test.ts
if [[ -n "${NATS_VERIFY_URL:-}" ]]; then
  run "BL-018/BL-019 heartbeat TTL and stream max_age against a real NATS server ($NATS_VERIFY_URL)" \
    node $SPRINT/verify-nats-message-ttl.js --url "$NATS_VERIFY_URL" --expect ttl
else
  echo "ℹ️  BL-018/BL-019 real-server stream checks not requested (set NATS_VERIFY_URL; evidence in request-log REQ-019, REQ-021)"
fi
if $QUICK; then
  warn "full jest run skipped (--quick)"
else
  run "Full test suite (npx jest)" npx jest --maxWorkers=4
fi
echo

# Known pre-existing issue: tools/brat/src/dev-mcp/agent-dev-e2e.test.ts provisions real contexts into the
# repo during a full jest run and leaves residue.
if ! git diff --quiet -- .brat/ephemeral-contexts.yaml 2>/dev/null; then
  warn ".brat/ephemeral-contexts.yaml modified (agent-dev e2e test residue); restore with: git restore .brat/ephemeral-contexts.yaml"
fi
if [[ -n "$(git status --porcelain -- env/ 2>/dev/null | grep -v '^?? env/staging/' || true)" ]]; then
  warn "env/ has changes outside env/staging (agent-dev e2e residue?): $(git status --porcelain -- env/ | grep -v '^?? env/staging/' | tr '\n' ' ')"
fi

echo "──────────────────────────────────────────"
echo "Passed: $PASSED  Failed: $FAILED  Warnings: $WARNINGS"
echo "Staging end-to-end validation (BL-016) is recorded separately in $SPRINT/verification-report.md."
if (( FAILED > 0 )); then
  echo "❌ Sprint 71 validation FAILED"
  exit 1
fi
echo "✅ Sprint 71 validation PASSED"
