#!/usr/bin/env bash
# Sprint 72 (sprint-72-5vrcoa) deliverable validation: Extensibility - External MCP Server Import
#
# Usage (from the repository/worktree root):
#   planning/sprint-72-5vrcoa/validate_deliverable.sh             # verify deps, full validation incl. full jest
#   planning/sprint-72-5vrcoa/validate_deliverable.sh --install   # run `npm ci` first
#   planning/sprint-72-5vrcoa/validate_deliverable.sh --quick     # skip the full jest run
#
# Exits non-zero if any check fails. Makes no changes to any environment (npm ci only with --install).
#
# AGENTS.md §2.6 steps "start local runtime / health checks / deployment dry-run" are replaced by the
# staging end-to-end validation (BL-017), recorded in verification-report.md: agent-dev contexts are
# unreliable (Sprint 70), and `brat bit deploy --dry-run` is not side-effect-free on remote contexts.
#
# The full jest run excludes the suites that provision real agent-dev contexts into the repository and
# leave residue (agent-dev-context-manager, environment-validation, and dev-mcp/tools/agent-dev.test.ts,
# whose "provision returns JSON response" test scaffolds an auto-named context). agent-dev-e2e is NOT
# excluded (REQ-032): it cleans up after itself, and excluding it hid a real defect (its
# `docker compose down` failure was the generated compose's llm-bot -> inactive tool-gateway dependency,
# not the environment). The residue checks below still guard the repository.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
SPRINT=planning/sprint-72-5vrcoa
BASE="${SPRINT_BASE:-48028894}"   # sprint branch point (Release 0.53.0)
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
trap 'echo "❌ FAIL: unexpected error at line $LINENO: $BASH_COMMAND"; FAILED=$((FAILED + 1))' ERR
pass() { echo "✅ PASS: $1"; PASSED=$((PASSED + 1)); }
fail() { echo "❌ FAIL: $1"; FAILED=$((FAILED + 1)); }
warn() { echo "⚠️  WARN: $1"; WARNINGS=$((WARNINGS + 1)); }

run() {
  local desc="$1"; shift
  local log; log="$(mktemp -t sprint72-validate.XXXXXX)"
  if "$@" >"$log" 2>&1; then
    pass "$desc"
    rm -f "$log"
  else
    fail "$desc (log: $log)"
    tail -25 "$log" | sed 's/^/    /'
  fi
}

require_grep() {
  if grep -qF -- "$2" "$3" 2>/dev/null; then pass "$1"; else fail "$1 ($3 lacks: $2)"; fi
}

forbid_grep() {
  if grep -qF -- "$2" "$3" 2>/dev/null; then fail "$1 ($3 contains: $2)"; else pass "$1"; fi
}

echo "🔍 Sprint 72 validation (root: $ROOT, base: $BASE)"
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
  documentation/schemas/mcp-import-event.v1.json \
  documentation/schemas/tool-lifecycle-event.v2.json \
  documentation/guides/external-mcp-import.md \
  documentation/guides/tool-lifecycle-migration.md \
  documentation/services/api-gateway.md \
  src/common/events/service-event.ts \
  src/services/api-gateway/principal.ts \
  src/services/api-gateway/error-frame.ts \
  src/apps/tool-orchestrator-service/modules/import/import-policy.ts \
  src/apps/tool-orchestrator-service/modules/import/connect-guard.ts \
  src/apps/tool-orchestrator-service/modules/import/external-tool-rows.ts \
  src/apps/tool-orchestrator-service/modules/import/mcp-import-handler.ts \
  src/apps/tool-orchestrator-service/modules/import/external-server-probe.ts \
  src/common/mcp/tool-list-refresher.ts \
  src/services/llm-bot/tool-refresh.ts \
  tools/fixtures/external-mcp-server/server.ts \
  tools/brat/src/business/mcp-import-request.ts \
  tools/brat/src/oclif-commands/tool/import.ts \
  tools/brat/src/dev-mcp/tools/mcp-import.ts; do
  if [[ -f "$f" ]]; then pass "exists: $f"; else fail "missing: $f"; fi
done
echo

echo "📜 Contracts"
for c in INTERNAL_MCP_IMPORT_REQUESTED_V1 INTERNAL_MCP_IMPORT_COMPLETED_V1 INTERNAL_MCP_IMPORT_FAILED_V1 \
         INTERNAL_TOOL_REGISTERED_V2 INTERNAL_TOOL_UPDATED_V2 INTERNAL_TOOL_DEPRECATED_V2 INTERNAL_TOOL_REMOVED_V2; do
  require_grep "events.ts exports $c" "export const $c" src/types/events.ts
done
for g in validateMcpImportRequestPayload isMcpImportRequestedEvent isMcpImportCompletedEvent isMcpImportFailedEvent isToolLifecycleEventV2 isInternalEventV2Envelope; do
  require_grep "events.ts exports $g" "export function $g" src/types/events.ts
done
require_grep "events.ts: Ingress.principal (D15)" "principal?: IngressPrincipal;" src/types/events.ts
for t in internal.mcp.import.requested.v1 internal.mcp.import.completed.v1 internal.mcp.import.failed.v1 \
         internal.tool.registered.v2 internal.tool.updated.v2 internal.tool.deprecated.v2 internal.tool.removed.v2; do
  require_grep "architecture.yaml registers $t" "    $t:" architecture.yaml
  require_grep "topic catalog documents $t" "$t" documentation/reference/topic-catalog.md
done
require_grep "architecture.yaml marks the tool v1 topics deprecated" "replacedBy: internal.tool.registered.v2" architecture.yaml
if node -e "
  const Ajv = require('ajv'); const addFormats = require('ajv-formats'); const fs = require('fs');
  const ajv = new Ajv({ strict: false }); addFormats(ajv);
  for (const f of ['mcp-import-event.v1.json', 'tool-lifecycle-event.v2.json', 'tool-lifecycle-event.v1.json']) {
    ajv.compile(JSON.parse(fs.readFileSync('documentation/schemas/' + f, 'utf8')));
  }
"; then
  pass "JSON schemas parse and compile (ajv draft-07)"
else
  fail "JSON schemas invalid"
fi
if node -e "
  const m = require('./src/common/feature-flags.manifest.json');
  const f = m.flags.find((x) => x.key === 'tool.external.import.enabled');
  if (!f || f.default !== false || f.env[0] !== 'ENABLE_EXTERNAL_MCP_IMPORT') process.exit(1);
"; then
  pass "manifest: tool.external.import.enabled present, default false"
else
  fail "manifest: tool.external.import.enabled missing or not default false"
fi
if grep -qE '^\s*-\s*(ENABLE_EXTERNAL_MCP_IMPORT|EXTERNAL_MCP_ALLOWED_HOSTS|API_GATEWAY_DEV_AUTO_GRANT|MCP_IMPORT_TIMEOUT_MS|MCP_IMPORT_MAX_TOOLS|MCP_IMPORT_REQUEST_MAX_AGE_MS|EXTERNAL_MCP_PROBE_INTERVAL_MS|EXTERNAL_MCP_PROBE_FAILURES)\b' architecture.yaml; then
  fail "Sprint 72 flags/settings must NOT be listed under architecture.yaml env (listed keys are required)"
else
  pass "Sprint 72 flags/settings are not required env keys"
fi
require_grep "seed data: mcp-import-request routing rule (D19)" "export const MCP_IMPORT_REQUEST_RULE_ID = 'mcp-import-request';" tools/brat/src/seeding/seed-data-definitions.ts
require_grep "seed data: the import rule is seeded" "getMcpImportRequestRule()," tools/brat/src/seeding/seed-data-definitions.ts
require_grep "local env: API_GATEWAY_DEV_AUTO_GRANT true (local only)" "API_GATEWAY_DEV_AUTO_GRANT: true" env/local/api-gateway.yaml
forbid_grep "gateway: no prefix auto-grant lookup left (D15)" "SELECT permissions FROM api_tokens WHERE data->>'uid'" src/services/api-gateway/auth.ts
forbid_grep "tool-orchestrator: the tool.import stub is gone (D8)" "'tool.import'," src/apps/tool-orchestrator-service.ts
require_grep "tool-orchestrator: import subscription is flag-gated" "features.enabled(FF_EXTERNAL_MCP_IMPORT)" src/apps/tool-orchestrator-service.ts
require_grep "ToolGateway: external tools called by remote name without _meta" "client.callTool({ name: external.remoteName, arguments: args }" src/apps/tool-orchestrator-service/modules/gateway/tool-gateway.ts
require_grep "client manager: external transport refuses redirects (D3)" "fetch: createNoRedirectFetch()" src/common/mcp/client-manager.ts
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
require_grep "import guide documents the mcp:import grant" "## Granting mcp:import to a token" documentation/guides/external-mcp-import.md
require_grep "migration guide states the REQ-008 deprecation timeline" "removed no earlier than 90 days after Sprint 72 merges" documentation/guides/tool-lifecycle-migration.md
# Links broken before Sprint 72 (present at $BASE) are allow-listed and reported as warnings.
run "relative links and anchors resolve (Sprint 72 docs)" node $SPRINT/check-doc-links.js \
  --allow documentation/guides/dev-mcp-messaging.md=../reference/api-gateway-client.md \
  --allow documentation/guides/dev-mcp-messaging.md=../reference/platform-presets.md \
  --allow documentation/guides/dev-mcp-messaging.md=../reference/event-injection-security.md \
  --allow documentation/guides/dev-mcp-messaging.md=./troubleshooting.md \
  --allow documentation/guides/tool-orchestrator.md=../reference/tool-registry-schema.md \
  --allow documentation/guides/tool-orchestrator.md=../reference/model-registry-schema.md \
  --allow documentation/guides/tool-orchestrator.md=./mcp-integration.md \
  --allow documentation/guides/tool-orchestrator.md=./rbac-configuration.md \
  --allow documentation/reference/topic-catalog.md=../concepts/messaging-system.md \
  --allow CLAUDE.md=../planning/sprint-359-brat-cli-reorganization/oclif-migration-guide.md \
  documentation/guides/external-mcp-import.md documentation/guides/tool-lifecycle-migration.md \
  documentation/services/api-gateway.md documentation/guides/dev-mcp-messaging.md \
  documentation/guides/mcp-dev-tools-reference.md documentation/guides/tool-orchestrator.md \
  documentation/tools/brat.md documentation/reference/topic-catalog.md CLAUDE.md $SPRINT/README.md
echo

echo "🛠  Build and static checks"
run "TypeScript compiles (npm run build)" npm run -s build
run "architecture.yaml validates (brat config validate)" npm run -s brat -- config validate
run "brat tool import is discoverable (oclif)" npm run -s brat -- tool import --help
LINT_FILES=()
while IFS= read -r f; do
  [[ -n "$f" ]] && LINT_FILES+=("$f")
done < <(git diff --name-only --diff-filter=ACMR "$BASE" -- 'src/*.ts' 'tools/brat/src/*.ts' 'tools/fixtures/*.ts' | sort -u)
if (( ${#LINT_FILES[@]} == 0 )); then
  fail "no TypeScript changes found since $BASE (wrong base?)"
else
  run "ESLint on the ${#LINT_FILES[@]} TypeScript files changed in Sprint 72" npx eslint "${LINT_FILES[@]}"
fi
echo

echo "🧪 Tests"
run "Sprint 72 targeted suites (contracts, flags, gateway hardening, routing, import, probe, refresh, entry points, chain)" npx jest \
  src/types/__tests__/mcp-import-events.test.ts \
  src/types/__tests__/tool-lifecycle-events.test.ts \
  src/common/__tests__/feature-flags-sprint72.test.ts \
  src/common/__tests__/feature-flags-sprint71.test.ts \
  src/common/__tests__/on-message-ack-guard.test.ts \
  src/common/__tests__/base-server-lifecycle-events.test.ts \
  src/common/events/service-event.test.ts \
  src/common/idempotency-middleware.test.ts \
  src/common/mcp/__tests__ \
  src/services/api-gateway \
  src/services/routing/__tests__/mcp-import-rule.test.ts \
  src/services/llm-bot/__tests__/tool-refresh.test.ts \
  src/apps/tool-orchestrator-service \
  tools/fixtures/external-mcp-server \
  tools/brat/src/business/mcp-import-request.test.ts \
  tools/brat/src/business/tool-import-command.test.ts \
  tools/brat/src/dev-mcp/__tests__/tools/mcp-import.test.ts \
  tools/brat/src/dev-mcp/__tests__/api-gateway-client.test.ts \
  tools/brat/src/dev-mcp/__tests__/request-handler.test.ts
if $QUICK; then
  warn "full jest run skipped (--quick)"
else
  run "Full test suite (npx jest, without the residue-leaving agent-dev suites)" npx jest --maxWorkers=4 \
    --testPathIgnorePatterns '/node_modules/' '/dist/' '/deprecated/' '/tools/brat/src/oclif-commands/' \
    'stream-analyst-service.test.ts' 'agent-dev-context-manager' 'environment-validation' \
    'dev-mcp/tools/agent-dev.test.ts'
fi
echo

# Residue check (Sprint 70 FOLLOW-006): agent-dev tests can provision contexts into the repository.
if ! git diff --quiet -- .brat/ephemeral-contexts.yaml 2>/dev/null; then
  fail ".brat/ephemeral-contexts.yaml modified (agent-dev residue); restore with: git restore .brat/ephemeral-contexts.yaml"
else
  pass "no agent-dev residue in .brat/ephemeral-contexts.yaml"
fi
if ls env 2>/dev/null | grep -q '^agent-dev-'; then
  fail "env/agent-dev-* directories present (agent-dev residue)"
else
  pass "no env/agent-dev-* residue"
fi
DIRTY="$(git status --porcelain --untracked-files=all -- . ':!env/staging' ':!.secure.staging' | grep -v '^?? planning/sprint-72-5vrcoa/' || true)"
if [[ -n "$DIRTY" ]]; then
  warn "working tree has uncommitted changes: $(echo "$DIRTY" | tr '\n' ' ')"
fi

echo "──────────────────────────────────────────"
echo "Passed: $PASSED  Failed: $FAILED  Warnings: $WARNINGS"
echo "Staging end-to-end validation (BL-017) is recorded separately in $SPRINT/verification-report.md."
if (( FAILED > 0 )); then
  echo "❌ Sprint 72 validation FAILED"
  exit 1
fi
echo "✅ Sprint 72 validation PASSED"
