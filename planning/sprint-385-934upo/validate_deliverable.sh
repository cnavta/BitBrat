#!/usr/bin/env bash
# Sprint 385 validation. Builds first (the runtime check and some suites use dist), then runs ESLint,
# the full Jest suite and the containerized runtime check in parallel.
#   --install   run npm ci first
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
CORES="$(getconf _NPROCESSORS_ONLN)"

run_check() { # name, command...
  local name="$1" log="$OUT/$1.log"; shift
  if "$@" > "$log" 2>&1; then echo "  PASS  $name" | tee -a "$OUT/results"
  else { echo "    --- last lines of $name ---"; tail -n 40 "$log" | sed 's/^/    /'; echo "  FAIL  $name"; } | tee -a "$OUT/results"; fi
}

[ "${1:-}" = "--install" ] && run_check npm-ci npm ci
run_check build npm run build
run_check config-validate npm run brat -- config validate

run_check eslint planning/sprint-385-934upo/evidence/eslint-check.sh &
run_check jest npx jest --maxWorkers=$((CORES * 2 / 3)) &
if docker info > /dev/null 2>&1; then run_check runtime-check planning/sprint-385-934upo/evidence/runtime-check.sh &
else echo "  SKIP  runtime-check (Docker is not running)"; fi
wait

grep -hE '^(Test Suites|Tests):|^FAIL ' "$OUT/jest.log" | sort -u | sed 's/^/    /'
grep -hE '^(PASS|FAIL) ' "$OUT/runtime-check.log" 2>/dev/null | sed 's/^/    /'
echo "Cloud dry run: none defined for this change (no architecture.yaml or deployment change)."
FAILED="$(grep -c '^  FAIL' "$OUT/results")"
echo "== $(grep -c '^  PASS' "$OUT/results") passed, $FAILED failed =="
[ "$FAILED" -eq 0 ]
