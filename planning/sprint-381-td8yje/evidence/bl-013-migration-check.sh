#!/usr/bin/env bash
# Check of migrations/037-retire-renamed-tools.sql on a THROWAWAY PostgreSQL 15 container (Sprint 381, BL-013).
# Starts a container of its own (no published port; psql runs inside it), removes it and its anonymous volume on exit,
# and touches nothing else. Run from anywhere:  bash planning/sprint-381-td8yje/evidence/bl-013-migration-check.sh
# Checks:
#   A. the staging shape: every old row and every replacement present, plus bystanders (bit.*, Tavily, grockle).
#      Dry run changes nothing; apply removes exactly the 35 old rows and backs them up; a second run changes nothing.
#   B. missing replacement: one old row whose new row is not there yet. The run fails and changes nothing.
#   C. partly done: an old row already gone while its replacement is missing is `done`, not a failure.
# Exits non-zero on the first failed check.
set -euo pipefail
cd "$(dirname "$0")/../../.."
NAME="bl013-check-$$"
MIGRATION=migrations/037-retire-renamed-tools.sql
cleanup() { docker rm -fv "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=bl013 postgres:15-alpine >/dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2 # the entrypoint restarts the server once after initialising
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
echo "PostgreSQL: $(docker exec "$NAME" psql -U postgres -tAc 'select version()' | cut -c1-40)"

db() { local d="$1"; shift; docker exec -i "$NAME" psql -U postgres -d "$d" "$@"; }
fp() { db "$1" -tA -c "select count(*)||' '||md5(coalesce(string_agg(id||data::text||updated_at::text, ',' order by id),'')) from platform_tool_registry" \
                   -c "select count(*) from information_schema.tables where table_name = 'platform_tool_registry_backup_037'" | tr '\n' '|'; }
fail() { echo "CHECK FAILED: $*" >&2; exit 1; }
expect() { [ "$2" = "$3" ] || fail "$1: expected '$3', got '$2'"; echo "ok: $1 ($2)"; }
schema() { db "$1" -v ON_ERROR_STOP=1 -q -c "CREATE TABLE platform_tool_registry (id TEXT PRIMARY KEY, data JSONB NOT NULL, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW());"; }

# The migration's own pair list (old<TAB>new), read from the file so the check cannot drift from it.
PAIRS=$(sed -nE "s/^  \('([^']+)',[[:space:]]*'([^']+)'\)[,;]?\$/\1\t\2/p" "$MIGRATION")
expect "the migration lists 35 pairs" "$(printf '%s\n' "$PAIRS" | grep -c .)" "35"
rows_sql() { # $1 = which column(s): old, new or both
  printf '%s\n' "$PAIRS" | while IFS=$'\t' read -r old new; do
    case "$1" in old|both) echo "('$old', '{\"canonicalName\":\"old\"}', '2026-01-01')," ;; esac
    case "$1" in new|both) echo "('$new', '{\"canonicalName\":\"new\"}', '2026-01-01')," ;; esac
  done
}
BYSTANDERS="('mcp:scheduler/bit.health', '{\"canonicalName\":\"bit.health\"}', '2026-01-01'),
 ('mcp:tavily-search', '{\"canonicalName\":\"tavily-search\"}', '2026-01-01'),
 ('grockle', '{\"canonicalName\":\"grockle\"}', '2026-01-01'),
 ('mcp:bid.create', '{\"canonicalName\":\"bid.create\"}', '2026-01-01')"

echo; echo "== A. staging shape =="
docker exec "$NAME" psql -U postgres -qc "CREATE DATABASE a" && schema a
db a -v ON_ERROR_STOP=1 -q -c "INSERT INTO platform_tool_registry (id, data, updated_at) VALUES $(rows_sql both) $BYSTANDERS;"
expect "fixture rows" "$(db a -tA -c 'select count(*) from platform_tool_registry')" "74"
BEFORE=$(fp a)
db a -v ON_ERROR_STOP=1 -v dry_run=1 < "$MIGRATION" | grep -E "retire|done|MISSING|DRY RUN" | tail -3
expect "dry run leaves the database as it was" "$(fp a)" "$BEFORE"
db a -v ON_ERROR_STOP=1 -q < "$MIGRATION" >/dev/null
AFTER1=$(fp a)
expect "apply leaves 39 rows (35 replacements + 4 bystanders)" "$(db a -tA -c 'select count(*) from platform_tool_registry')" "39"
expect "no old row left" "$(db a -tA -c "select count(*) from platform_tool_registry where data->>'canonicalName' = 'old'")" "0"
expect "bystanders untouched" "$(db a -tA -c "select string_agg(id, ',' order by id) from platform_tool_registry where data->>'canonicalName' not in ('old','new')")" "grockle,mcp:bid.create,mcp:scheduler/bit.health,mcp:tavily-search"
expect "the backup holds exactly the 35 old rows" "$(db a -tA -c "select count(*)||' '||count(*) filter (where data->>'canonicalName' = 'old') from platform_tool_registry_backup_037")" "35 35"
db a -v ON_ERROR_STOP=1 -q < "$MIGRATION" >/dev/null
expect "run 2 changes nothing" "$(fp a)" "$AFTER1"

echo; echo "== B. a replacement is missing =="
docker exec "$NAME" psql -U postgres -qc "CREATE DATABASE b" && schema b
db b -v ON_ERROR_STOP=1 -q -c "INSERT INTO platform_tool_registry (id, data, updated_at) VALUES $(rows_sql both) $BYSTANDERS;"
db b -v ON_ERROR_STOP=1 -q -c "DELETE FROM platform_tool_registry WHERE id = 'mcp:state.get';"
BBEFORE=$(fp b)
if db b -v ON_ERROR_STOP=1 -q < "$MIGRATION" > /tmp/bl013-b-$$.log 2>&1; then rm -f /tmp/bl013-b-$$.log; fail "run with a missing replacement succeeded"; fi
grep -o "replacement row missing for mcp:get_state -> mcp:state.get" /tmp/bl013-b-$$.log >/dev/null || { cat /tmp/bl013-b-$$.log; rm -f /tmp/bl013-b-$$.log; fail "the error does not name the missing pair"; }
rm -f /tmp/bl013-b-$$.log
echo "ok: the run fails and names mcp:get_state -> mcp:state.get"
expect "the failed run changed nothing (no backup table either)" "$(fp b)" "$BBEFORE"

echo; echo "== C. old row already gone, replacement missing =="
docker exec "$NAME" psql -U postgres -qc "CREATE DATABASE c" && schema c
db c -v ON_ERROR_STOP=1 -q -c "INSERT INTO platform_tool_registry (id, data, updated_at) VALUES $(rows_sql both) $BYSTANDERS;"
db c -v ON_ERROR_STOP=1 -q -c "DELETE FROM platform_tool_registry WHERE id IN ('internal:tool-orchestrator/tool.trace_request', 'internal:tool-orchestrator/tool.trace');"
db c -v ON_ERROR_STOP=1 -q < "$MIGRATION" >/dev/null
expect "the pair counts as done; the other 34 old rows are retired" "$(db c -tA -c "select count(*) from platform_tool_registry_backup_037")|$(db c -tA -c "select count(*) from platform_tool_registry where data->>'canonicalName' = 'old'")" "34|0"

echo; echo "ALL CHECKS PASSED"
