#!/usr/bin/env bash
# Check of migrations/036-normalize-tool-namespaces.sql on a THROWAWAY PostgreSQL 15 container (Sprint 75, BL-028).
# Starts a container of its own (random loopback port not even published; psql runs inside it), removes it and its
# anonymous volume on exit, and touches nothing else. Run from anywhere:  bash planning/sprint-75-nblegy/evidence/bl-028-migration-check.sh
# Checks: (A) the acceptance scenario: one "Tavily Web Search" row changes and nothing else, dry run changes nothing,
# a second run changes nothing; (B) edge data: duplicates, order, unusable list, non-string entries, invalid namespace
# rows; (C) the SQL helpers equal the TypeScript ones on the shared case table. Exits non-zero on the first failed check.
set -euo pipefail
cd "$(dirname "$0")/../../.."
NAME="bl028-check-$$"
MIGRATION=migrations/036-normalize-tool-namespaces.sql
CASES=src/common/mcp/__tests__/fixtures/namespace-normalization-cases.json
cleanup() { docker rm -fv "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=bl028 postgres:15-alpine >/dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2 # the entrypoint restarts the server once after initialising
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
echo "PostgreSQL: $(docker exec "$NAME" psql -U postgres -tAc 'select version()' | cut -c1-40)"

db() { local d="$1"; shift; docker exec -i "$NAME" psql -U postgres -d "$d" "$@"; }
fp() { db "$1" -tA -c "select count(*)||' '||md5(coalesce(string_agg(id||data::text||updated_at::text, ',' order by id),'')) from platform_tool_registry" \
                   -c "select count(*)||' '||md5(coalesce(string_agg(id||data::text||updated_at::text, ',' order by id),'')) from platform_tool_namespaces" \
                   -c "select count(*) from information_schema.tables where table_name like '%backup_036'" | tr '\n' '|'; }
fail() { echo "CHECK FAILED: $*" >&2; exit 1; }
expect() { [ "$2" = "$3" ] || fail "$1: expected '$3', got '$2'"; echo "ok: $1 ($2)"; }
schema() { db "$1" -v ON_ERROR_STOP=1 -q -c "CREATE TABLE platform_tool_registry (id TEXT PRIMARY KEY, data JSONB NOT NULL, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()); CREATE TABLE platform_tool_namespaces (id TEXT PRIMARY KEY, data JSONB NOT NULL, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW());"; }

echo; echo "== A. acceptance scenario =="
docker exec "$NAME" psql -U postgres -qc "CREATE DATABASE a" && schema a
db a -v ON_ERROR_STOP=1 -q <<'SQL'
INSERT INTO platform_tool_registry (id, data, updated_at) VALUES
 ('mcp:tavily-search', '{"canonicalName":"tavily-search","namespaces":["Tavily Web Search"]}', '2026-01-01'),
 ('internal:bit/info', '{"canonicalName":"bit.info","namespaces":["platform/admin","platform","admin"]}', '2026-01-01'),
 ('mcp:utility/counter', '{"canonicalName":"counter.get","namespaces":["utility"]}', '2026-01-01'),
 ('mcp:story/begin', '{"canonicalName":"story.begin","namespaces":["domain/creative","domain/storytelling","creative/writing"]}', '2026-01-01'),
 ('mcp:empty-list', '{"canonicalName":"empty.list","namespaces":[]}', '2026-01-01'),
 ('mcp:no-namespaces', '{"canonicalName":"no.namespaces"}', '2026-01-01'),
 ('mcp:not-an-array', '{"canonicalName":"not.array","namespaces":"utility"}', '2026-01-01');
INSERT INTO platform_tool_namespaces (id, data) VALUES
 ('platform/admin', '{"path":"platform/admin","displayName":"Platform Admin","parent":"platform","toolCount":1,"tags":[]}'),
 ('utility', '{"path":"utility","displayName":"Utility","parent":null,"toolCount":1,"tags":[]}');
SQL
BEFORE=$(fp a); echo "before:        $BEFORE"
db a -v ON_ERROR_STOP=1 -v dry_run=1 < "$MIGRATION" | sed -n '/^== Registry/,/^(1 row)/p'
expect "dry run leaves the database as it was" "$(fp a)" "$BEFORE"
db a -v ON_ERROR_STOP=1 -q < "$MIGRATION" >/dev/null
AFTER1=$(fp a); echo "after run 1:   $AFTER1"
expect "run 1 touched exactly one registry row" "$(db a -tA -c "select count(*) from platform_tool_registry where updated_at <> '2026-01-01'")" "1"
expect "that row is the Tavily row, now tavily-web-search" "$(db a -tA -c "select id||' '||(data->'namespaces')::text from platform_tool_registry where updated_at <> '2026-01-01'")" 'mcp:tavily-search ["tavily-web-search"]'
expect "its namespace row was created" "$(db a -tA -c "select data->>'displayName' from platform_tool_namespaces where id = 'tavily-web-search'")" "Tavily-web-search"
expect "the backup holds the original" "$(db a -tA -c "select (data->'namespaces')::text from platform_tool_registry_backup_036")" '["Tavily Web Search"]'
db a -v ON_ERROR_STOP=1 -q < "$MIGRATION" >/dev/null
expect "run 2 changes nothing" "$(fp a)" "$AFTER1"

echo; echo "== B. edge data =="
docker exec "$NAME" psql -U postgres -qc "CREATE DATABASE edge" && schema edge
db edge -v ON_ERROR_STOP=1 -q <<'SQL'
INSERT INTO platform_tool_registry (id, data, updated_at) VALUES
 ('t-tavily-a', '{"namespaces":["Tavily Web Search"]}', '2026-01-01'),
 ('t-tavily-b', '{"namespaces":["Tavily Web Search"]}', '2026-01-01'),
 ('t-dup',      '{"namespaces":["Tavily Web Search","tavily-web-search"]}', '2026-01-01'),
 ('t-nested',   '{"namespaces":["Domain/Creative Writing","/platform//admin/","B","a","b"]}', '2026-01-01'),
 ('t-unusable', '{"namespaces":["!!!"]}', '2026-01-01'),
 ('t-mixed',    '{"namespaces":["!!!","Ok Name"]}', '2026-01-01'),
 ('t-nonstring','{"namespaces":[5,"Ok Name2"]}', '2026-01-01'),
 ('t-valid',    '{"namespaces":["utility"]}', '2026-01-01');
INSERT INTO platform_tool_namespaces (id, data) VALUES
 ('Tavily Web Search', '{"path":"Tavily Web Search","displayName":"Tavily Web Search","parent":null,"toolCount":2,"tags":[]}'),
 ('/bad/', '{"path":"/bad/","toolCount":0}'),
 ('utility', '{"path":"utility","displayName":"Utility","parent":null,"toolCount":1,"tags":[]}');
SQL
EBEFORE=$(fp edge)
db edge -v ON_ERROR_STOP=1 -v dry_run=1 < "$MIGRATION" | sed -n '/^== Registry/,/^CREATE TABLE/p'
expect "dry run leaves the edge database as it was" "$(fp edge)" "$EBEFORE"
db edge -v ON_ERROR_STOP=1 -q < "$MIGRATION" >/dev/null
EAFTER1=$(fp edge)
expect "rewritten rows" "$(db edge -tA -c "select string_agg(id, ',' order by id) from platform_tool_registry where updated_at <> '2026-01-01'")" "t-dup,t-mixed,t-nested,t-nonstring,t-tavily-a,t-tavily-b"
expect "t-nested: normalised, de-duplicated, first-seen order" "$(db edge -tA -c "select (data->'namespaces')::text from platform_tool_registry where id='t-nested'")" '["domain/creative-writing", "platform/admin", "b", "a"]'
expect "t-unusable is left unchanged" "$(db edge -tA -c "select (data->'namespaces')::text from platform_tool_registry where id='t-unusable'")" '["!!!"]'
expect "invalid namespace rows are gone, valid ones created (8 rows)" "$(db edge -tA -c "select count(*) from platform_tool_namespaces where id !~ '^[a-z0-9-]+(/[a-z0-9-]+)*\$'")|$(db edge -tA -c "select count(*) from platform_tool_namespaces")" "0|8"
expect "tavily-web-search counts its three tools" "$(db edge -tA -c "select data->>'toolCount' from platform_tool_namespaces where id='tavily-web-search'")" "3"
expect "the deleted namespace rows are in the backup" "$(db edge -tA -c "select string_agg(id, ',' order by id) from platform_tool_namespaces_backup_036")" "/bad/,Tavily Web Search"
db edge -v ON_ERROR_STOP=1 -q < "$MIGRATION" >/dev/null
expect "run 2 changes nothing" "$(fp edge)" "$EAFTER1"

echo; echo "== C. SQL helpers against the shared TypeScript case table =="
python3 -I - "$MIGRATION" "$CASES" > /tmp/bl028-equivalence-$$.sql <<'PY'
import json, sys
mig = open(sys.argv[1]).read()
funcs = mig[mig.index('CREATE FUNCTION pg_temp.bb_ns_segment'):mig.index('-- ============================================================================\n-- Step 1')]
c = json.load(open(sys.argv[2]))
doc = json.dumps({"segments": c["segments"], "paths": c["paths"]}, ensure_ascii=False)
print(funcs)
print("WITH c AS (SELECT e->>1 AS expected, pg_temp.bb_ns_segment(e->>0) AS got FROM jsonb_array_elements($j$%s$j$::jsonb->'segments') e UNION ALL SELECT e->>1, pg_temp.bb_ns_path(e->>0) FROM jsonb_array_elements($j$%s$j$::jsonb->'paths') e) SELECT count(*)||' cases, '||count(*) FILTER (WHERE got IS DISTINCT FROM expected)||' different' FROM c;" % (doc, doc))
PY
RESULT=$(db edge -tA -v ON_ERROR_STOP=1 < /tmp/bl028-equivalence-$$.sql | tail -1); rm -f /tmp/bl028-equivalence-$$.sql
expect "SQL equals TypeScript on every case" "$RESULT" "34 cases, 0 different"
echo; echo "ALL CHECKS PASSED"
