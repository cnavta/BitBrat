#!/usr/bin/env bash
# Sprint 384 (sprint-384-kmvcr4) deliverable validation: composition registration, progress tool, deferred bugs.
#
#   planning/sprint-384-kmvcr4/validate_deliverable.sh                    # full validation
#   planning/sprint-384-kmvcr4/validate_deliverable.sh --install          # run `npm ci` first
#   planning/sprint-384-kmvcr4/validate_deliverable.sh --quick            # skip the full Jest run
#   planning/sprint-384-kmvcr4/validate_deliverable.sh --staging-dry-run  # also plan a utility staging deploy
#
# Exits non-zero if any check fails. It deploys nothing. --staging-dry-run only reads staging (port discovery over
# ssh). Before implementation, the "sprint outcome" checks are expected to fail.
#
# AGENTS.md 2.6 "start local runtime" is not run here: staging is the runtime target (human direction since
# Sprint 72). Staging results are recorded in verification-report.md.
#
# ACCEPTED ESLint BASELINE (same as sprints 381 and 382), rule no-case-declarations:
#   src/services/utility/scope-resolver.ts:167
#   tools/brat/src/test-migration.ts:177, :182, :206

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

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

# Results go to files, because independent checks run as parallel background jobs.
ok()   { echo "  PASS  $1" | tee -a "$OUT/results"; }
fail() { echo "  FAIL  $1" | tee -a "$OUT/results"; }

run_check() { # name, command...
  local name="$1"; shift
  local log="$OUT/$(echo "$name" | tr -c 'A-Za-z0-9' '_').log"
  if "$@" > "$log" 2>&1; then ok "$name"; else
    { echo "    --- last lines of $name ---"; tail -n 40 "$log" | sed 's/^/    /'; }
    fail "$name"
  fi
}

echo "== Sprint 384 validation in $ROOT =="

$INSTALL && run_check "npm ci" npm ci

build_job() { # config validate runs from dist, so it follows the build
  run_check "root build (npm run build)" npm run build
  run_check "config validate (brat config validate)" npm run brat -- config validate
}

eslint_job() {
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
}

jest_job() { # half the cores: the build and ESLint run at the same time
  if $QUICK; then
    run_check "changed-area suites" npx jest --maxWorkers=50% src/common src/apps/tool-orchestrator-service src/services/utility src/services/image-gen-mcp src/services/oauth tools/brat/src/orchestration
    echo "  SKIP  full Jest (--quick)"
  else
    run_check "full Jest" npx jest --maxWorkers=50%
  fi
  grep -hE '^(Test Suites|Tests):|^FAIL' "$OUT"/*[jJ]est*.log "$OUT"/changed_area*.log 2>/dev/null | sort -u | sed 's/^/    /'
}

build_job &
eslint_job &
jest_job &

echo "== sprint outcome checks =="

# BL-025: the namespace mapping.
if node - <<'JS'
const yaml = require('js-yaml');
const doc = yaml.load(require('fs').readFileSync('architecture.yaml', 'utf8'));
const ns = (doc.toolNamespaces || {})['chat/progress'];
if (!ns || !(ns.tools || []).includes('utility:agent.sendProgressUpdate')) {
  console.log('    chat/progress does not map utility:agent.sendProgressUpdate');
  process.exit(1);
}
JS
then ok "chat/progress namespace (BL-025)"; else fail "chat/progress namespace (BL-025)"; fi

# BL-026: the stub that reported success without sending is gone.
if grep -rqE "Progress update acknowledged|handleSendProgressUpdate" src/apps/tool-orchestrator-service src/apps/tool-orchestrator-service.ts; then
  fail "progress stub removed (BL-026)"
else ok "progress stub removed (BL-026)"; fi

# BL-007: no hard-coded user in the example composition's steps (comments ignored).
if sed 's/#.*//' examples/compositions/image-generate-with-notes.yaml | grep -q "UB1993GLB"; then
  fail "no hard-coded user in image-generate-with-notes (BL-007)"
else ok "no hard-coded user in image-generate-with-notes (BL-007)"; fi

wait

if $STAGING_DRY_RUN; then
  run_check "staging dry run (utility)" npm run brat -- bit deploy utility --context staging --dry-run
else
  echo "  SKIP  staging dry run (pass --staging-dry-run)"
fi

echo "== working tree after the run (informational) =="
git status --short | sed 's/^/    /'

PASSED=$(grep -c PASS "$OUT/results")
FAILED=$(grep -c FAIL "$OUT/results")
echo "== $PASSED passed, $FAILED failed =="
[ "$FAILED" -eq 0 ]
