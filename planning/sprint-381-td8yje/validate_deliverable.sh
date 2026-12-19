#!/usr/bin/env bash
# Sprint 381 (sprint-381-td8yje) deliverable validation: tool namespace rework.
#
# Usage (from anywhere inside the worktree):
#   planning/sprint-381-td8yje/validate_deliverable.sh              # full validation
#   planning/sprint-381-td8yje/validate_deliverable.sh --install    # run `npm ci` first (root and web package)
#   planning/sprint-381-td8yje/validate_deliverable.sh --quick      # skip the full Jest run
#
# Exits non-zero if any check fails. It deploys nothing, touches no staging host and needs no network
# (npm ci only with --install).
#
# Checks: root build, ESLint, `brat config validate`, full Jest, and the web/admin-ui package's build,
# tests and lint.
#
# ACCEPTED BASELINE (evidence/bl-001-baseline.md, base b146af01): ESLint reports exactly these four errors,
# all rule no-case-declarations, in files this sprint does not touch:
#   src/services/utility/scope-resolver.ts:167
#   tools/brat/src/test-migration.ts:177
#   tools/brat/src/test-migration.ts:182
#   tools/brat/src/test-migration.ts:206
# Any other ESLint error fails the script. If one of the four disappears the script says so; update the list.
# No Jest suite is excluded.
#
# AGENTS.md section 2.6 steps "start local runtime" and "health checks" are not run here: staging is the only
# runtime target (execution plan decision P-6). They are replaced by the staging checks BL-016 (rollout),
# BL-017 (grockle replacement) and BL-018 (acceptance), recorded in evidence/ and in verification-report.md.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
SPRINT=planning/sprint-381-td8yje

INSTALL=false
QUICK=false
for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=true ;;
    --quick) QUICK=true ;;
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

echo "== Sprint 381 validation in $ROOT =="

if $INSTALL; then
  run_check "npm ci (root)" npm ci
  [ -f web/admin-ui/package.json ] && run_check "npm ci (web/admin-ui)" npm --prefix web/admin-ui ci
fi

run_check "root build (npm run build)" npm run build
run_check "config validate (brat config validate)" npm run brat -- config validate

# ESLint: compare the reported errors with the accepted baseline.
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
then ok "ESLint (root; accepted baseline only)"; else fail "ESLint (root)"; fi

if $QUICK; then
  echo "  SKIP  full Jest (--quick)"
else
  npx jest > "$OUT/jest.log" 2>&1
  JEST_EXIT=$?
  grep -E '^(Test Suites|Tests):' "$OUT/jest.log" | sed 's/^/    /'
  if [ "$JEST_EXIT" -eq 0 ]; then ok "full Jest"; else
    fail "full Jest"; grep -E '^FAIL' "$OUT/jest.log" | sort -u | sed 's/^/    /'
    # The log is deleted on exit, so print each failing test's error block (decisive line included) now.
    echo "    --- failing tests ---"
    awk '/^  ● /{show = ($0 !~ /^  ● Console/); n = 0} show && n < 20 {print; n++}' "$OUT/jest.log" | head -n 200 | sed 's/^/    /'
  fi
fi

if [ -f web/admin-ui/package.json ]; then
  run_check "web build (npm run build:web)" npm run build:web
  run_check "web tests (npm run test:web)" npm run test:web
  run_check "web lint (npm run lint:web)" npm run lint:web
else
  echo "  FAIL  web checks (web/admin-ui/package.json missing)"; FAILED=$((FAILED + 1))
fi

echo "== working tree after the run (informational) =="
git status --short | sed 's/^/    /'

echo "== $PASSED passed, $FAILED failed =="
[ "$FAILED" -eq 0 ]
