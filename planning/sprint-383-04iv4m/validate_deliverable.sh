#!/usr/bin/env bash
# Sprint 383 (sprint-383-04iv4m) validation. The sprint changes planning documents only.
#   validate_deliverable.sh          # npm ci, artifact checks, build, full Jest
#   validate_deliverable.sh --quick  # artifact checks only
# Local runtime, health checks and deployment dry-run (AGENTS.md 2.6) do not apply: nothing deployable changed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
S=planning/sprint-383-04iv4m

echo "== artifacts"
for f in sprint-manifest.yaml backlog.yaml request-log.md technical-architecture.md \
         verification-report.md retro.md key-learnings.md publication.yaml; do
  [ -s "$S/$f" ] || { echo "missing: $S/$f"; exit 1; }
done

echo "== only planning files changed since the base commit"
base=$(sed -n 's/^baseCommit: //p' "$S/sprint-manifest.yaml")
other=$({ git diff --name-only "$base"; git ls-files --others --exclude-standard; } | grep -v "^$S/" || true)
[ -z "$other" ] || { echo "unexpected changes:"; echo "$other"; exit 1; }

if [ "${1:-}" != "--quick" ]; then
  echo "== npm ci";  npm ci
  echo "== build";   npm run build
  echo "== test";    npm test
fi
echo "VALIDATION PASSED"
