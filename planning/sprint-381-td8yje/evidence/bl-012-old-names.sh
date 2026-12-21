#!/usr/bin/env bash
# Sprint 381 BL-012: find the old tool names (TA §4.1 renames) in code and docs.
# Exits 0 when every hit is allowlisted, 1 otherwise. Usage: bash bl-012-old-names.sh [--all] [--strict]
#   --all     also print allowlisted hits.
#   --strict  also fail on `grockle` (BL-017 replaced that composition on staging; only the replacement note is allowed).
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

# The 35 source renames; `grockle` (BL-017) is checked separately below. The two Tavily names are not here: `tavily-search` and
# `tavily-extract` stay the registry's canonical names; only the advertised name changes (`as: web.search|web.extract`).
OLD='generate_image|start_story|get_current_scene|process_action|commit_scene|update_world_state'
OLD+='|bid\.getMax|bid\.getMin|bid\.getClosest|get_state|get_state_prefix|propose_mutation'
OLD+='|create_schedule|get_schedule|list_schedules|update_schedule|delete_schedule|create_rule|get_rule|list_rules'
OLD+='|event_stream_analyzer\.observer\.(create|update|remove|list|status)|event_stream_analyzer\.metrics\.get'
OLD+='|tool\.trace_request|tool\.get_health|tool\.get_metrics|tool\.update_config|tool\.advertisement\.explain'
OLD+='|model\.get_metrics|ban_user|update_user|create_api_token'
PATTERN="(^|[^A-Za-z0-9_])(${OLD})([^A-Za-z0-9_]|$)"

# Paths where old names are expected: history, migrations, the rename tables, test fixtures that use names as data.
ALLOW_PATHS=(
  ':!planning' ':!deprecated' ':!migrations' ':!**/node_modules/**' ':!**/*.v1-backup'
  ':!src/common/tool-namespaces/__tests__/**'
  # Tests name tools as fixture data (parsers, catalogs, characterisation); the services' own registration tests
  # already assert the new names (BL-009 – BL-011).
  ':!**/*.test.ts' ':!**/*.test.tsx' ':!**/*.spec.ts' ':!**/__tests__/**'
  ':!planning/sprint-381-td8yje/evidence/**'
  # Dated records of past work: they describe the system as it was.
  ':!documentation/migrations/FIRESTORE_MIGRATION_AUDIT.md' ':!documentation/migrations/IDENTITY_ROLES_MISSING_FIX.md'
)
# Line-level allowlist (extended regex): non-tool identifiers that share a spelling with an old tool name.
# The one line that records the grockle -> image.generate_with_notes replacement (tool-workbench.md) is allowed.
# Kept narrow on purpose: a broad pattern (e.g. "Sprint [0-9]+") would hide real hits on the same line.
ALLOW_LINES='routing\.create_rule|\.(error|rejected)'"'"

HITS=$(git grep -nIE "$PATTERN" -- src tools web documentation CLAUDE.md "${ALLOW_PATHS[@]}" || true)
BAD=$(printf '%s\n' "$HITS" | grep -vE "$ALLOW_LINES" | grep -v '^$' || true)
ALLOWED=$(printf '%s\n' "$HITS" | grep -E "$ALLOW_LINES" | grep -v '^$' || true)

ALL=0; STRICT=0
for a in "$@"; do case "$a" in --all) ALL=1 ;; --strict) STRICT=1 ;; esac; done
GROCKLE=$(git grep -nIE '(^|[^A-Za-z0-9_])(grockle)([^A-Za-z0-9_]|$)' -- src tools web documentation CLAUDE.md "${ALLOW_PATHS[@]}" || true)
GROCKLE=$(printf "%s\n" "$GROCKLE" | grep -vF '(it replaced `grockle` in Sprint 381)' | grep -v "^$" || true)
if [[ -n "$GROCKLE" ]]; then
  echo "== grockle (BL-017 replaced it; must be 0): $(printf '%s\n' "$GROCKLE" | wc -l | tr -d ' ') lines"; printf '%s\n' "$GROCKLE"
  [[ $STRICT == 1 ]] && BAD_GROCKLE=1
fi
[[ $ALL == 1 && -n "$ALLOWED" ]] && { echo "== allowlisted"; echo "$ALLOWED"; }
if [[ -n "$BAD" ]]; then
  echo "== old tool names still present ($(printf '%s\n' "$BAD" | wc -l | tr -d ' ') lines)"; echo "$BAD"; exit 1
fi
[[ -n "${BAD_GROCKLE:-}" ]] && exit 1
echo "OK: no old tool names outside the allowlist ($(printf '%s\n' "$ALLOWED" | grep -c . ) allowlisted lines)"
