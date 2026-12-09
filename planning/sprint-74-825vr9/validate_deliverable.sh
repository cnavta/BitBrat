#!/usr/bin/env bash
# Sprint 74 (sprint-74-825vr9) deliverable validation: follow-up items and bugs from Sprints 71-73
#
# Usage (from the repository/worktree root):
#   planning/sprint-74-825vr9/validate_deliverable.sh             # full validation, full jest twice
#   planning/sprint-74-825vr9/validate_deliverable.sh --install   # run `npm ci` first
#   planning/sprint-74-825vr9/validate_deliverable.sh --once      # full jest once instead of twice
#   planning/sprint-74-825vr9/validate_deliverable.sh --quick     # skip the full jest runs
#
# Exits non-zero if any check fails. It changes no environment: no deploy, no staging access, no
# network (npm ci only with --install).
#
# AGENTS.md §2.6 steps "start local runtime / health checks / deployment dry-run" are covered by the
# staging end-to-end validation (BL-018), recorded in verification-report.md: agent-dev contexts are
# unreliable (Sprint 70) and staging is the agreed test target (Sprint 72).
#
# The base (execution-plan D1, then D10 in REQ-004): the sprint branch starts at 0e1694a4, a commit
# that contains origin/main (5b6ed3e2) plus an older architecture.yaml, package.json,
# package-lock.json and CHANGELOG.md (version 0.41.2, no tool-orchestrator service). On the human's
# decision D10 the four files were set back to origin/main's content in one sprint commit (BL-020).
# The script therefore compares against origin/main's commit and requires that the four files equal it.
#
# EXPECTED FAILURES: none since BL-020. While the old architecture.yaml was in the tree
# (BL-001 to BL-017), two source-guard tests failed because it had no tool-orchestrator service
# (evidence/bl-001-baseline.md):
#   src/common/__tests__/feature-flags-sprint71.test.ts
#     "Sprint 71 settings are never required keys (D10 source guard) computes none of them as
#      required for any service": `Expected value: "tool-orchestrator"`
#   src/common/__tests__/feature-flags-sprint72.test.ts
#     "Sprint 72 settings are never required keys (D12 source guard) computes none of them as
#      required for any service": `Expected: ArrayContaining ["tool-orchestrator", "api-gateway"]`
# No suite is excluded. If architecture.yaml ever lacks tool-orchestrator again, the script reports
# it as a failure of the base check and accepts exactly those two test failures, so that the rest
# of the suite can still be judged.
#
# The full suite runs twice (BL-013): the second run shows that the first left nothing behind
# that changes a result. The working tree and the git-ignored .env.brat are compared before and
# after each run.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
SPRINT=planning/sprint-74-825vr9
BRANCH_POINT=0e1694a4               # sprint branch point (D1); contains origin/main
BASE="${SPRINT_BASE:-5b6ed3e2}"     # origin/main at sprint start (Release 0.55.0); diffs are taken against it
FULL_RUNS=2
INSTALL=false
for arg in "$@"; do
  case "$arg" in
    --quick) FULL_RUNS=0 ;;
    --once) FULL_RUNS=1 ;;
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
  local log; log="$(mktemp -t sprint74-validate.XXXXXX)"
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

echo "🔍 Sprint 74 validation (root: $ROOT, base: $BASE)"
echo

echo "🌿 Base (execution-plan D1 and D10)"
if git merge-base --is-ancestor "$BRANCH_POINT" HEAD 2>/dev/null && git merge-base --is-ancestor "$BASE" HEAD 2>/dev/null; then
  pass "the branch point $BRANCH_POINT and origin/main at sprint start ($BASE) are ancestors of HEAD"
else
  fail "the branch point $BRANCH_POINT or $BASE is not an ancestor of HEAD"
fi
FOUR_FILES_DIFF="$(git diff --name-only "$BASE" -- architecture.yaml package.json package-lock.json CHANGELOG.md | tr '\n' ' ')"
if [[ -z "$FOUR_FILES_DIFF" ]]; then
  pass "architecture.yaml, package.json, package-lock.json and CHANGELOG.md equal origin/main's at sprint start (D10)"
else
  fail "files that must equal origin/main's differ: $FOUR_FILES_DIFF"
fi
if git rev-parse --verify --quiet origin/main >/dev/null && git merge-base --is-ancestor origin/main HEAD 2>/dev/null; then
  pass "origin/main is an ancestor of HEAD"
else
  warn "origin/main is not an ancestor of HEAD (the branch needs a merge or rebase before it can land)"
fi
if grep -qE '^  tool-orchestrator:' architecture.yaml; then
  HAS_TOOL_ORCHESTRATOR=true
  pass "architecture.yaml defines tool-orchestrator"
else
  HAS_TOOL_ORCHESTRATOR=false
  fail "architecture.yaml does not define tool-orchestrator; do not deploy from this tree"
fi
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
  $SPRINT/dev-mcp-stdout-probe.js \
  $SPRINT/evidence/bl-001-baseline.md \
  $SPRINT/evidence/bl-018-staging-e2e.md \
  $SPRINT/verification-report.md \
  $SPRINT/retro.md \
  $SPRINT/key-learnings.md \
  src/common/__tests__/base-server-shutdown.test.ts \
  src/common/tool-count-warning.ts \
  src/common/__tests__/tool-count-warning.test.ts \
  src/common/profiles/__tests__/llm-profile-prepare-tools.test.ts \
  src/services/llm-bot/processor.tool-count-warning.spec.ts \
  src/apps/__tests__/llm-bot-tool-count-setting.test.ts \
  src/apps/tool-orchestrator-service/modules/types/logger.ts \
  src/apps/tool-orchestrator-service/__tests__/logger-call-order.test.ts \
  src/apps/tool-orchestrator-service/__tests__/mcp-namespace-tool-count-warning.test.ts \
  src/apps/tool-orchestrator-service/modules/lifecycle/__tests__/fake-document-store.test.ts \
  tools/brat/bin/dev-mcp.js \
  tools/brat/bin/dev-mcp.test.ts \
  tools/brat/src/dev-mcp/stdio-guard.ts \
  tools/brat/src/dev-mcp/__tests__/stdout-protocol.test.ts \
  tools/brat/src/dev-mcp/__tests__/api-gateway-client.connect-failure.test.ts \
  tools/brat/src/dev-mcp/test-utils/temp-repo-root.ts \
  tools/brat/src/orchestration/deployment/docker-compose-strategy-single-service-remote.spec.ts \
  tools/brat/src/orchestration/deployment/docker-compose-strategy-dry-run-remote.spec.ts \
  tools/brat/src/orchestration/docker/orchestrator.single-service-remote.spec.ts \
  tools/brat/src/orchestration/docker/orchestrator.dry-run-remote.spec.ts \
  tools/staging-check/tool-args-check.js \
  tools/staging-check/tool-args-check.test.ts; do
  if [[ -f "$f" ]]; then pass "exists: $f"; else fail "missing: $f"; fi
done
echo

echo "📜 Code contracts"
TOS=src/apps/tool-orchestrator-service.ts
STRATEGY=tools/brat/src/orchestration/deployment/docker-compose-strategy.ts
require_grep "BL-003: a hung shutdown is logged and ends with exit 1" "'base_server.shutdown.timeout'" src/common/base-server.ts
require_grep "BL-003: BIT_SHUTDOWN_TIMEOUT_MS is an optional numeric setting" "name: 'BIT_SHUTDOWN_TIMEOUT_MS', defaultValue: 8_000" src/common/tool-lifecycle-config.ts
require_grep "BL-004: the single-service compose file is completed for remote hosts" "private finalizeMinimalCompose(" "$STRATEGY"
require_grep "BL-004/BL-018: the single-service compose file names the external network by its declared Docker name" "name: externalNetworkName," "$STRATEGY"
forbid_grep "BL-004/BL-018: the external network is not named by its compose key" "name: networkName," "$STRATEGY"
require_grep "BL-005: dev-mcp start keeps stdout for the protocol" "reserveStdoutForProtocol();" tools/brat/src/oclif-commands/dev-mcp/start.ts
require_grep "BL-005: brat mcp setup writes the launcher entry" "tools/brat/bin/dev-mcp.js" tools/brat/src/cli/mcp-setup.ts
require_grep "BL-006: a dry run does not sync to the remote host" "[dry-run] Would sync" tools/brat/src/orchestration/docker/orchestrator.ts
require_grep "BL-006: remote hooks are not run in a dry run" "[dry-run] Would run" tools/brat/src/orchestration/hooks/hook-executor.ts
require_grep "BL-007: the test document store returns keys in JSONB order" "inJsonbOrder" src/apps/tool-orchestrator-service/modules/lifecycle/__fixtures__/fake-document-store.ts
require_grep "BL-008: tool-orchestrator modules use the message-first logger type" "export interface ModuleLogger" src/apps/tool-orchestrator-service/modules/types/logger.ts
forbid_grep "BL-009: llm-bot no longer maps tool names to registry ids" "mapToolNameToRegistryId" src/common/profiles/llm-profile.ts
if [[ "$(grep -cF -- "toolArgsKeys: Object.keys(toolArgs)," "$TOS")" -ge 3 ]]; then
  pass "BL-010: toolArgsKeys is logged on the root, namespace and own-tool paths"
else
  fail "BL-010: toolArgsKeys is not logged on all three paths in $TOS"
fi
require_grep "BL-011: the namespace event carries the correlationId" "const correlationId = meta?.correlationId || serverContext?.http?.req?.headers.get('x-correlation-id');" "$TOS"
require_grep "BL-011: ApiGatewayClient does not emit an unhandled error" "if (this.listenerCount('error') > 0) {" tools/brat/src/dev-mcp/api-gateway-client.ts
require_grep "BL-012: llm-bot tool-count warning" "'llm_bot.tool_count_above_threshold'" src/services/llm-bot/processor.ts
require_grep "BL-012: namespace endpoint tool-count warning" "'mcp_server.namespace_tool_count_above_threshold'" "$TOS"
for setting in BIT_SHUTDOWN_TIMEOUT_MS LLM_TOOL_COUNT_WARN MCP_NAMESPACE_TOOL_COUNT_WARN; do
  forbid_grep "optional setting $setting is not listed in architecture.yaml" "$setting" architecture.yaml
done
require_grep "BL-013: the agent-dev tools accept a test manager" "export function setAgentDevManager(" tools/brat/src/dev-mcp/tools/agent-dev.ts
require_grep "BL-013: the tool test works on a temporary root" "createTempRepoRoot()" tools/brat/src/dev-mcp/tools/agent-dev.test.ts
require_grep "BL-013: the lifecycle test works on a temporary root" "createTempRepoRoot()" tools/brat/src/dev-mcp/agent-dev-e2e.test.ts
forbid_grep "BL-013: the lifecycle test does not use the repository root" "path.resolve(__dirname, '../../../..')" tools/brat/src/dev-mcp/agent-dev-e2e.test.ts
forbid_grep "BL-013: no test writes the real architecture.yaml back" "fs.writeFileSync(yamlPath" src/common/__tests__/base-server-yaml.test.ts
if node -e "
  const y = require('js-yaml');
  const d = y.load(require('fs').readFileSync('$SPRINT/backlog.yaml', 'utf8'));
  const ok = ['todo','in-progress','blocked','done','deferred','cancelled'];
  const bad = d.items.filter((i) => !ok.includes(i.status) || (i.status === 'blocked' && !i.blocked_reason)
    || (i.status === 'done' && (!Array.isArray(i.evidence) || i.evidence.length === 0))
    || !Array.isArray(i.history) || i.history.length === 0);
  const wip = d.items.filter((i) => i.status === 'in-progress');
  if (bad.length) { console.error('invalid: ' + bad.map((i) => i.id).join(', ')); process.exit(1); }
  if (wip.length > 1) { console.error('more than one item in progress: ' + wip.map((i) => i.id).join(', ')); process.exit(1); }
"; then
  pass "backlog.yaml: valid statuses; blocked items have reasons; done items have evidence; history present; WIP limit 1"
else
  fail "backlog.yaml invalid"
fi
echo

echo "📚 Documentation"
require_grep "env-var reference: BIT_SHUTDOWN_TIMEOUT_MS" "### BIT_SHUTDOWN_TIMEOUT_MS" documentation/reference/environment-variables.md
require_grep "env-var reference: LLM_TOOL_COUNT_WARN" "#### LLM_TOOL_COUNT_WARN" documentation/reference/environment-variables.md
require_grep "env-var reference: MCP_NAMESPACE_TOOL_COUNT_WARN" "#### MCP_NAMESPACE_TOOL_COUNT_WARN" documentation/reference/environment-variables.md
require_grep "brat guide: bit deploy --dry-run" "#### \`bit deploy --dry-run\`" documentation/tools/brat.md
require_grep "messaging guide: connecting an MCP client" "## Connecting an MCP Client" documentation/guides/dev-mcp-messaging.md
require_grep "messaging guide: tool-argument check" "## Staging Validation: Tool-Argument Check" documentation/guides/dev-mcp-messaging.md
require_grep "tool-orchestrator guide: which arguments arrived" "### Which Arguments Arrived (log field \`toolArgsKeys\`)" documentation/guides/tool-orchestrator.md
require_grep "llm-bot doc: tool input schemas" "## Tool input schemas" documentation/services/llm-bot.md

# Links in every Markdown file the sprint touched. A broken link that the base version of the file
# already contains is reported as a warning; a broken link added by the sprint fails.
DOCS=()
while IFS= read -r f; do
  [[ -n "$f" && -f "$f" ]] && DOCS+=("$f")
done < <(git diff --name-only --diff-filter=ACMR "$BASE" -- '*.md' ':!planning' | sort -u)
if (( ${#DOCS[@]} == 0 )); then
  fail "no Markdown changes found since $BASE (wrong base?)"
else
  LINKS_LOG="$(mktemp -t sprint74-links.XXXXXX)"
  node $SPRINT/check-doc-links.js "${DOCS[@]}" >"$LINKS_LOG" 2>&1 || true
  NEW_BROKEN=0
  OLD_BROKEN=0
  while IFS= read -r line; do
    file="${line#BROKEN }"; file="${file%%: *}"
    target="${line#BROKEN *: }"; target="${target%% (*}"
    if git show "$BASE:$file" 2>/dev/null | grep -qF -- "($target)"; then
      OLD_BROKEN=$((OLD_BROKEN + 1))
    else
      NEW_BROKEN=$((NEW_BROKEN + 1))
      echo "    new broken link in $file: $target"
    fi
  done < <(grep '^BROKEN ' "$LINKS_LOG" || true)
  if ! grep -q '^doc links: ' "$LINKS_LOG"; then
    fail "the link check did not run (log: $LINKS_LOG)"
  elif (( NEW_BROKEN > 0 )); then
    fail "$NEW_BROKEN broken link(s) added in the ${#DOCS[@]} Markdown files changed in Sprint 74"
  else
    pass "no broken link added in the ${#DOCS[@]} Markdown files changed in Sprint 74 ($(grep '^doc links: ' "$LINKS_LOG" | sed 's/, 0 known pre-existing//'))"
    (( OLD_BROKEN > 0 )) && warn "$OLD_BROKEN broken link(s) in those files were already in the base version (not fixed in Sprint 74)"
    rm -f "$LINKS_LOG"
  fi
fi
echo

echo "🛠  Build and static checks"
run "TypeScript compiles (npm run build)" npm run -s build
run "architecture.yaml validates (brat config validate)" npm run -s brat -- config validate
LINT_FILES=()
while IFS= read -r f; do
  [[ -n "$f" && -f "$f" ]] && LINT_FILES+=("$f")
done < <(git diff --name-only --diff-filter=ACMR "$BASE" -- 'src/*.ts' 'tools/*.ts' 'tools/*.js' | sort -u)
if (( ${#LINT_FILES[@]} == 0 )); then
  fail "no source changes found since $BASE (wrong base?)"
else
  run "ESLint on the ${#LINT_FILES[@]} source files changed in Sprint 74" npx eslint "${LINT_FILES[@]}"
fi
echo

echo "🧪 Tests"
run "dev MCP stdout probe (real server process through the launcher; needs the build)" node $SPRINT/dev-mcp-stdout-probe.js
run "logger-call guard (no object-first logger call in tool-orchestrator)" npx jest src/apps/tool-orchestrator-service/__tests__/logger-call-order.test.ts
run "Sprint 74 targeted suites (shutdown, deploy, dev MCP, llm-bot, tool-orchestrator, staging check)" npx jest \
  src/common/__tests__/base-server-shutdown.test.ts \
  src/common/__tests__/base-server-yaml.test.ts \
  src/common/__tests__/tool-count-warning.test.ts \
  src/common/profiles/__tests__ \
  src/services/llm-bot \
  src/apps/__tests__/llm-bot-tool-count-setting.test.ts \
  src/apps/tool-orchestrator-service \
  tools/brat/bin \
  tools/brat/src/cli/__tests__/dev-mcp-stdout.test.ts \
  tools/brat/src/cli/__tests__/mcp-setup.test.ts \
  tools/brat/src/dev-mcp \
  tools/brat/src/orchestration \
  tools/staging-check

# What the full suite may not change: the working tree as git sees it, and git-ignored files that
# agent-dev provisioning used to write.
tree_state() {
  git status --porcelain --untracked-files=all
  echo "env.brat: $( [[ -f .env.brat ]] && shasum .env.brat | cut -d' ' -f1 || echo absent )"
  echo "architecture.yaml: $(shasum architecture.yaml | cut -d' ' -f1)"
  echo "agent-dev env dirs: $(ls env 2>/dev/null | grep -c '^agent-dev-' || true)"
  echo "agent-dev compose files: $(ls infrastructure/docker-compose 2>/dev/null | grep -c 'agent-dev' || true)"
  echo "doctor test file: $( [[ -e .brat/.doctor-test ]] && echo present || echo absent )"
}

# Passes when the suites that failed are exactly the expected ones for this base.
check_full_run() {
  node -e "
    const r = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
    const root = process.cwd() + '/';
    const expected = process.argv[2] === 'true' ? [] : [
      'src/common/__tests__/feature-flags-sprint71.test.ts',
      'src/common/__tests__/feature-flags-sprint72.test.ts',
    ];
    const failedSuites = r.testResults.filter((s) => s.status === 'failed');
    const failed = failedSuites.map((s) => s.name.replace(root, '')).sort();
    console.log('suites: ' + r.numPassedTestSuites + ' passed, ' + r.numFailedTestSuites + ' failed, ' + r.numPendingTestSuites
      + ' skipped; tests: ' + r.numPassedTests + ' passed, ' + r.numFailedTests + ' failed, ' + r.numPendingTests + ' skipped');
    const unexpected = failed.filter((f) => !expected.includes(f));
    const missing = expected.filter((f) => !failed.includes(f));
    // Each expected-red suite has exactly one failing test, the source guard.
    const wrongShape = failedSuites.filter((s) => expected.includes(s.name.replace(root, '')))
      .filter((s) => s.assertionResults.filter((a) => a.status === 'failed').length !== 1
        || !/are never required keys/.test(s.assertionResults.find((a) => a.status === 'failed').fullName));
    if (unexpected.length) console.log('unexpected failures: ' + unexpected.join(', '));
    if (missing.length) console.log('expected to fail on this base but passed: ' + missing.join(', '));
    if (wrongShape.length) console.log('expected-red suites fail in another way: ' + wrongShape.map((s) => s.name.replace(root, '')).join(', '));
    process.exit(unexpected.length || missing.length || wrongShape.length ? 1 : 0);
  " "$1" "$2"
}

if (( FULL_RUNS == 0 )); then
  warn "full jest runs skipped (--quick)"
else
  for n in $(seq 1 "$FULL_RUNS"); do
    BEFORE="$(tree_state)"
    RESULT="$(mktemp -t sprint74-jest.XXXXXX)"
    LOG="$(mktemp -t sprint74-jest-log.XXXXXX)"
    npx jest --json --outputFile="$RESULT" >"$LOG" 2>&1 || true
    if [[ ! -s "$RESULT" ]]; then
      fail "full test suite, run $n of $FULL_RUNS: no result (log: $LOG)"
      tail -15 "$LOG" | sed 's/^/    /'
      continue
    fi
    if SUMMARY="$(check_full_run "$RESULT" "$HAS_TOOL_ORCHESTRATOR")"; then
      if $HAS_TOOL_ORCHESTRATOR; then
        pass "full test suite (npx jest), run $n of $FULL_RUNS: $SUMMARY"
      else
        pass "full test suite (npx jest), run $n of $FULL_RUNS: only the two failures caused by architecture.yaml without tool-orchestrator. $(echo "$SUMMARY" | head -1)"
      fi
      rm -f "$RESULT" "$LOG"
    else
      fail "full test suite (npx jest), run $n of $FULL_RUNS (result: $RESULT, log: $LOG)"
      echo "$SUMMARY" | sed 's/^/    /'
    fi
    AFTER="$(tree_state)"
    if [[ "$BEFORE" == "$AFTER" ]]; then
      pass "run $n left the working tree, .env.brat and architecture.yaml unchanged, and no agent-dev files"
    else
      fail "run $n changed the repository:"
      diff <(echo "$BEFORE") <(echo "$AFTER") | sed 's/^/    /'
    fi
  done
fi
echo

DIRTY="$(git status --porcelain --untracked-files=all -- . ':!env/staging' ':!.secure.staging' | grep -v "^?? $SPRINT/" || true)"
if [[ -n "$DIRTY" ]]; then
  warn "working tree has uncommitted changes: $(echo "$DIRTY" | tr '\n' ' ')"
fi

echo "──────────────────────────────────────────"
echo "Passed: $PASSED  Failed: $FAILED  Warnings: $WARNINGS"
echo "Staging end-to-end validation (BL-018) is recorded separately in $SPRINT/verification-report.md."
if (( FAILED > 0 )); then
  echo "❌ Sprint 74 validation FAILED"
  exit 1
fi
echo "✅ Sprint 74 validation PASSED"
