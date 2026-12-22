#!/usr/bin/env bash
# Sprint 382 (sprint-382-p20ryw) deliverable validation: obs-mcp platform enablement.
#
# Usage (from anywhere inside the worktree):
#   planning/sprint-382-p20ryw/validate_deliverable.sh                     # full validation
#   planning/sprint-382-p20ryw/validate_deliverable.sh --install           # run `npm ci` first
#   planning/sprint-382-p20ryw/validate_deliverable.sh --quick             # skip the full Jest run
#   planning/sprint-382-p20ryw/validate_deliverable.sh --staging-dry-run   # also plan an obs-mcp staging deploy
#
# Exits non-zero if any check fails. Without --staging-dry-run it deploys nothing and touches no staging host.
# --staging-dry-run runs `bit deploy obs-mcp --context staging --dry-run`: hooks, file syncs and compose commands
# are only printed (read-only `docker ps` over ssh for port discovery); it needs the git-ignored
# .secure.staging files in this worktree.
#
# Checks: root build, `brat config validate`, ESLint against the accepted baseline, the obs-mcp health check
# rule, the orchestrator suites (BL-007), full Jest.
#
# ACCEPTED ESLint BASELINE (same as sprint-381-td8yje; files this sprint does not touch), rule no-case-declarations:
#   src/services/utility/scope-resolver.ts:167
#   tools/brat/src/test-migration.ts:177, :182, :206
#
# AGENTS.md 2.6 "start local runtime" / "health checks" are not run here: staging is the runtime target
# (memory/user direction since Sprint 72). The staging checks for BL-002..BL-005 and BL-007 are recorded in
# verification-report.md.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

INSTALL=false
QUICK=false
STAGING_DRY_RUN=false
for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=true ;;
    --quick) QUICK=true ;;
    --staging-dry-run) STAGING_DRY_RUN=true ;;
    *) echo "unknown option: $arg"; exit 2 ;;
  esac
done

PASSED=0
FAILED=0
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

ok()   { PASSED=$((PASSED + 1)); echo "  PASS  $1"; }
fail() { FAILED=$((FAILED + 1)); echo "  FAIL  $1"; }

run_check() { # name, command...
  local name="$1"; shift
  local log="$OUT/$(echo "$name" | tr -c 'A-Za-z0-9' '_').log"
  if "$@" > "$log" 2>&1; then ok "$name"; else fail "$name"; echo "    --- last lines of $name ---"; tail -n 25 "$log" | sed 's/^/    /'; fi
}

echo "== Sprint 382 validation in $ROOT =="

$INSTALL && run_check "npm ci" npm ci

run_check "root build (npm run build)" npm run build
run_check "config validate (brat config validate)" npm run brat -- config validate

ACCEPTED='src/services/utility/scope-resolver.ts:167 tools/brat/src/test-migration.ts:177 tools/brat/src/test-migration.ts:182 tools/brat/src/test-migration.ts:206'
npx eslint . -f json > "$OUT/eslint.json" 2> "$OUT/eslint.err"
if node - "$OUT/eslint.json" "$ROOT" "$ACCEPTED" <<'JS'
const fs = require('fs');
const [file, root, accepted] = process.argv.slice(2);
let data;
try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.log('    ESLint output is not JSON'); process.exit(2); }
const acceptedSet = new Set(accepted.split(' '));
const seen = new Set();
const unexpected = [];
for (const f of data) {
  const rel = f.filePath.replace(root + '/', '');
  for (const m of f.messages) {
    if (m.severity < 2) continue;
    const key = `${rel}:${m.line}`;
    if (acceptedSet.has(key) && m.ruleId === 'no-case-declarations') seen.add(key);
    else unexpected.push(`${key} ${m.ruleId} ${m.message}`);
  }
}
for (const k of acceptedSet) if (!seen.has(k)) console.log(`    note: accepted baseline error no longer reported: ${k}`);
if (unexpected.length) { console.log('    unexpected ESLint errors:'); unexpected.slice(0, 40).forEach((u) => console.log('      ' + u)); process.exit(1); }
console.log(`    ${seen.size} accepted baseline error(s), 0 unexpected`);
JS
then ok "ESLint (accepted baseline only)"; else fail "ESLint"; fi

# BL-001 / BL-006: the health check calls /mcp with the bearer token and fails on 401, 404 and 5xx.
if node - <<'JS'
const yaml = require('js-yaml');
const fs = require('fs');
const doc = yaml.load(fs.readFileSync('infrastructure/docker-compose/services/obs-mcp.compose.yaml', 'utf8'));
const test = doc.services['obs-mcp'].healthcheck.test;
const cmd = Array.isArray(test) ? test.join(' ') : String(test);
const need = ["path: '/mcp'", 'Bearer', 'statusCode === 401', 'statusCode === 404', 'statusCode >= 500'];
const missing = need.filter((n) => !cmd.includes(n));
if (cmd.includes('/sse')) missing.push('still references /sse');
if (missing.length) { console.log('    missing: ' + missing.join(', ')); process.exit(1); }
JS
then ok "obs-mcp health check rule (/mcp, bearer, 401/404/5xx)"; else fail "obs-mcp health check rule"; fi

run_check "orchestrator suites (BL-007)" npx jest tools/brat/src/orchestration/docker

if $QUICK; then
  echo "  SKIP  full Jest (--quick)"
else
  npx jest > "$OUT/jest.log" 2>&1
  JEST_EXIT=$?
  grep -E '^(Test Suites|Tests):' "$OUT/jest.log" | sed 's/^/    /'
  if [ "$JEST_EXIT" -eq 0 ]; then ok "full Jest"; else
    fail "full Jest"; grep -E '^FAIL' "$OUT/jest.log" | sort -u | sed 's/^/    /'
    echo "    --- failing tests ---"
    awk '/^  ● /{show = ($0 !~ /^  ● Console/); n = 0} show && n < 20 {print; n++}' "$OUT/jest.log" | head -n 200 | sed 's/^/    /'
  fi
fi

if $STAGING_DRY_RUN; then
  if npm run brat -- bit deploy obs-mcp --context staging --dry-run > "$OUT/dry.log" 2>&1 \
     && grep -q 'Pulling prebuilt image(s): obs-mcp' "$OUT/dry.log" \
     && grep -q 'docker compose .* pull obs-mcp' "$OUT/dry.log"; then
    ok "staging dry run plans 'pull obs-mcp' (BL-007)"
  else
    fail "staging dry run"; tail -n 25 "$OUT/dry.log" | sed 's/^/    /'
  fi
else
  echo "  SKIP  staging dry run (pass --staging-dry-run)"
fi

echo "== working tree after the run (informational) =="
git status --short | sed 's/^/    /'

echo "== $PASSED passed, $FAILED failed =="
[ "$FAILED" -eq 0 ]
