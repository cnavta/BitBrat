#!/usr/bin/env bash
# Sprint 73 (sprint-73-e6sq95) deliverable validation: llm-bot Multi-Namespace MCP Connections
#
# Usage (from the repository/worktree root):
#   planning/sprint-73-e6sq95/validate_deliverable.sh             # verify deps, full validation incl. full jest
#   planning/sprint-73-e6sq95/validate_deliverable.sh --install   # run `npm ci` first
#   planning/sprint-73-e6sq95/validate_deliverable.sh --quick     # skip the full jest run
#
# Exits non-zero if any check fails. Makes no changes to any environment (npm ci only with --install).
#
# AGENTS.md §2.6 steps "start local runtime / health checks / deployment dry-run" are replaced by the
# staging end-to-end validation (BL-010), recorded in verification-report.md: agent-dev contexts are
# unreliable (Sprint 70), and `brat bit deploy --dry-run` is not side-effect-free on remote contexts.
#
# The full jest run is the same command as the BL-001 baseline (`npx jest --ci`), which passed on the
# base commit with no failures and left no agent-dev residue. The residue checks below still guard the
# repository.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
SPRINT=planning/sprint-73-e6sq95
BASE="${SPRINT_BASE:-72c75d78}"   # sprint branch point (Release 0.54.0)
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
  local log; log="$(mktemp -t sprint73-validate.XXXXXX)"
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

echo "🔍 Sprint 73 validation (root: $ROOT, base: $BASE)"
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
  $SPRINT/sprint-manifest.yaml \
  $SPRINT/check-doc-links.js \
  $SPRINT/evidence/bl-001-baseline.txt \
  src/common/mcp/namespace-endpoints.ts \
  src/common/mcp/__tests__/namespace-endpoints.test.ts \
  src/common/mcp/__tests__/client-manager-shared-ownership.test.ts \
  src/common/profiles/__tests__/mcp-client-profile.test.ts \
  src/common/profiles/__tests__/mcp-client-profile-retry.test.ts \
  src/common/profiles/__tests__/mcp-client-profile-namespaces.test.ts \
  src/apps/tool-orchestrator-service/__tests__/mcp-namespace-endpoints.test.ts; do
  if [[ -f "$f" ]]; then pass "exists: $f"; else fail "missing: $f"; fi
done
echo

echo "📜 Code and configuration contracts"
require_grep "profile reads TOOL_ORCHESTRATOR_NAMESPACES" "process.env[TOOL_ORCHESTRATOR_NAMESPACES_ENV]" src/common/profiles/mcp-client-profile.ts
require_grep "profile fails closed (D5)" "'bit.mcp_client.namespaces_invalid'" src/common/profiles/mcp-client-profile.ts
forbid_grep "profile no longer appends /mcp blindly (D6)" "!gatewayUrl.endsWith('/mcp')" src/common/profiles/mcp-client-profile.ts
require_grep "manager re-points shared items (D8)" "private async releaseItems(" src/common/mcp/client-manager.ts
forbid_grep "orchestrator no longer calls the missing handler (D10)" "baseThis.handleMcpSseRequest" src/apps/tool-orchestrator-service.ts
require_grep "orchestrator serves namespaces through the SDK handler (D10)" "toNodeHandler(createMcpHandler(() => server))" src/apps/tool-orchestrator-service.ts
require_grep "orchestrator namespace routes check MCP_AUTH_TOKEN (D10)" "const auth = this.mcpAuthMiddleware();" src/apps/tool-orchestrator-service.ts
require_grep "base /mcp uses the shared auth middleware" "const authMiddleware = this.mcpAuthMiddleware();" src/common/base-server.ts
require_grep "architecture.yaml declares TOOL_ORCHESTRATOR_NAMESPACES for llm-bot" "      - TOOL_ORCHESTRATOR_NAMESPACES  # Sprint 73" architecture.yaml
require_grep "local overlay documents the variable (commented out)" "# TOOL_ORCHESTRATOR_NAMESPACES: platform,domain/creative" env/local/llm-bot.yaml
if grep -qE '^TOOL_ORCHESTRATOR_NAMESPACES:' env/local/llm-bot.yaml; then
  fail "local overlay must not set TOOL_ORCHESTRATOR_NAMESPACES (local behavior unchanged)"
else
  pass "local overlay leaves TOOL_ORCHESTRATOR_NAMESPACES unset"
fi
if git diff --quiet "$BASE" -- src/apps/llm-bot-service.ts; then
  pass "llm-bot-service.ts unchanged (Sprint 72 refresher wiring untouched, D9)"
else
  fail "llm-bot-service.ts changed since $BASE"
fi
if node -e "
  const y = require('js-yaml');
  const d = y.load(require('fs').readFileSync('$SPRINT/backlog.yaml', 'utf8'));
  const ok = ['todo','in-progress','blocked','done','deferred','cancelled'];
  const bad = d.items.filter((i) => !ok.includes(i.status) || (i.status === 'blocked' && !i.blocked_reason)
    || (i.status === 'done' && (!Array.isArray(i.evidence) || i.evidence.length === 0))
    || !Array.isArray(i.history) || i.history.length === 0);
  if (bad.length) { console.error(bad.map((i) => i.id).join(', ')); process.exit(1); }
"; then
  pass "backlog.yaml: valid statuses; blocked items have reasons; done items have evidence; history present"
else
  fail "backlog.yaml invalid"
fi
echo

echo "📚 Documentation"
require_grep "llm-bot doc: tool provider connections section" "## Tool provider connections" documentation/services/llm-bot.md
require_grep "env-var reference: TOOL_ORCHESTRATOR_NAMESPACES" "#### TOOL_ORCHESTRATOR_NAMESPACES" documentation/reference/environment-variables.md
require_grep "tool-orchestrator guide: endpoint section" "## MCP Endpoints: Root and Namespaces (Sprint 73)" documentation/guides/tool-orchestrator.md
# Links broken before Sprint 73 (present at $BASE) are allow-listed and reported as warnings.
run "relative links and anchors resolve (Sprint 73 docs)" node $SPRINT/check-doc-links.js \
  --allow documentation/reference/environment-variables.md=../guides/execution-contexts.md \
  --allow "documentation/reference/environment-variables.md=../guides/execution-contexts.md#environment-scaffolding" \
  --allow documentation/guides/tool-orchestrator.md=../reference/tool-registry-schema.md \
  --allow documentation/guides/tool-orchestrator.md=../reference/model-registry-schema.md \
  --allow documentation/guides/tool-orchestrator.md=./mcp-integration.md \
  --allow documentation/guides/tool-orchestrator.md=./rbac-configuration.md \
  documentation/services/llm-bot.md documentation/reference/environment-variables.md \
  documentation/architecture/bit-model-technical-architecture.md documentation/guides/tool-orchestrator.md
echo

echo "🛠  Build and static checks"
run "TypeScript compiles (npm run build)" npm run -s build
run "architecture.yaml validates (brat config validate)" npm run -s brat -- config validate
LINT_FILES=()
while IFS= read -r f; do
  [[ -n "$f" ]] && LINT_FILES+=("$f")
done < <(git diff --name-only --diff-filter=ACMR "$BASE" -- 'src/*.ts' 'tools/*.ts' | sort -u)
if (( ${#LINT_FILES[@]} == 0 )); then
  fail "no TypeScript changes found since $BASE (wrong base?)"
else
  run "ESLint on the ${#LINT_FILES[@]} TypeScript files changed in Sprint 73" npx eslint "${LINT_FILES[@]}"
fi
echo

echo "🧪 Tests"
run "Sprint 73 targeted suites (helper, manager ownership, profile, real SDK, orchestrator endpoints, refresher, llm-bot)" npx jest \
  src/common/mcp/__tests__ \
  src/common/profiles/__tests__ \
  src/apps/tool-orchestrator-service \
  src/services/llm-bot \
  src/apps/__tests__/llm-bot-tool-orchestrator.integration.test.ts
if $QUICK; then
  warn "full jest run skipped (--quick)"
else
  run "Full test suite (npx jest --ci, same command as the BL-001 baseline)" npx jest --ci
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
DIRTY="$(git status --porcelain --untracked-files=all -- . ':!env/staging' ':!.secure.staging' | grep -v '^?? planning/sprint-73-e6sq95/' || true)"
if [[ -n "$DIRTY" ]]; then
  warn "working tree has uncommitted changes: $(echo "$DIRTY" | tr '\n' ' ')"
fi

echo "──────────────────────────────────────────"
echo "Passed: $PASSED  Failed: $FAILED  Warnings: $WARNINGS"
echo "Staging end-to-end validation (BL-010) is recorded separately in $SPRINT/verification-report.md."
if (( FAILED > 0 )); then
  echo "❌ Sprint 73 validation FAILED"
  exit 1
fi
echo "✅ Sprint 73 validation PASSED"
