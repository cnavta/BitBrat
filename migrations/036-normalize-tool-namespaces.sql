-- Migration 036: Normalise tool namespaces
-- Sprint 75 (sprint-75-nblegy), BL-028, technical-architecture.md 5.5
--
-- Purpose:
--   A namespace in the tool registry must be a path of lowercase letters, digits and hyphens, in segments
--   separated by single slashes (NAMESPACE_PATTERN in src/common/mcp/namespace-endpoints.ts). Some rows hold a
--   server name as it was written, for example "Tavily Web Search" (mcp:tavily-search, mcp:tavily-extract). Such a
--   tool is advertised as "Tavily Web Search.<name>" and cannot be reached on a namespace endpoint.
--
-- Rule (the same as toNamespaceSegment / normalizeNamespacePath in TypeScript; a test keeps the two equal):
--   per path segment: trim, lower-case, replace each run of characters outside a-z0-9- with one "-", strip
--   leading and trailing "-"; empty segments are dropped; entries that are empty afterwards are dropped; duplicates
--   are removed, first-seen order kept. "Tavily Web Search" becomes "tavily-web-search".
--
-- What it does, in one transaction:
--   1. Lists the registry rows it would rewrite (read-only), and the namespace rows it would remove.
--   2. Copies the rows it is about to change into platform_tool_registry_backup_036 (and the namespace rows it is
--      about to delete into platform_tool_namespaces_backup_036). A row already in a backup table is not copied
--      again, so a second run never overwrites the first run's copy.
--   3. Rewrites data->'namespaces' of every platform_tool_registry row whose list changes. A row whose list would
--      become EMPTY (nothing usable in it) is listed as UNUSABLE and left unchanged: that needs a person.
--   4. Creates platform_tool_namespaces rows for the new valid paths of the rewritten rows, if missing.
--   5. Deletes platform_tool_namespaces rows whose id is not a valid namespace path.
--   6. Checks that no row would still change, and fails (rolling everything back) if one would.
--
-- Idempotent: after one run the normalisation changes nothing, so a second run rewrites, creates and deletes nothing.
-- Non-destructive for rows it does not list. Does not touch any other field of a registry row except updated_at.
--
-- Schema: DocumentStore generic shape (id TEXT, data JSONB, created_at, updated_at); see migration 033.
--
-- Apply (dry run first, it rolls back and changes nothing):
--   psql -v ON_ERROR_STOP=1 -v dry_run=1 -f migrations/036-normalize-tool-namespaces.sql
--   psql -v ON_ERROR_STOP=1 -f migrations/036-normalize-tool-namespaces.sql
-- Do not use --single-transaction: the file has its own BEGIN and COMMIT / ROLLBACK.
-- The running tool-orchestrator refreshes its registry cache every 60 seconds, so the change shows within a minute.
--
-- Rollback (only needed after a committed run):
--   UPDATE platform_tool_registry r SET data = b.data, updated_at = NOW()
--     FROM platform_tool_registry_backup_036 b WHERE r.id = b.id;
--   INSERT INTO platform_tool_namespaces SELECT * FROM platform_tool_namespaces_backup_036 ON CONFLICT (id) DO NOTHING;
--   DROP TABLE platform_tool_registry_backup_036; DROP TABLE platform_tool_namespaces_backup_036;

BEGIN;

-- ============================================================================
-- Helpers (session-local: they disappear with the connection)
-- ============================================================================
CREATE FUNCTION pg_temp.bb_ns_segment(raw text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(regexp_replace(regexp_replace(lower(btrim(raw)), '[^a-z0-9-]+', '-', 'g'), '^-+|-+$', '', 'g'), '')
$$;

CREATE FUNCTION pg_temp.bb_ns_path(raw text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(string_agg(s.seg, '/' ORDER BY s.ord), '')
  FROM (
    SELECT pg_temp.bb_ns_segment(t.part) AS seg, t.ord
    FROM unnest(string_to_array(raw, '/')) WITH ORDINALITY AS t(part, ord)
  ) s
  WHERE s.seg IS NOT NULL
$$;

-- The normalised list: strings only, each normalised, unusable ones dropped, de-duplicated, first-seen order.
-- NULL when the value is not a JSON array.
CREATE FUNCTION pg_temp.bb_ns_list(namespaces jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(namespaces) = 'array' THEN
    COALESCE((
      SELECT jsonb_agg(p.path ORDER BY p.first_ord)
      FROM (
        SELECT n.path, min(n.ord) AS first_ord
        FROM (
          SELECT pg_temp.bb_ns_path(e.value #>> '{}') AS path, e.ord
          FROM jsonb_array_elements(namespaces) WITH ORDINALITY AS e(value, ord)
          WHERE jsonb_typeof(e.value) = 'string'
        ) n
        WHERE n.path IS NOT NULL
        GROUP BY n.path
      ) p
    ), '[]'::jsonb)
  END
$$;

-- ============================================================================
-- Step 1: list what would change (read-only; this is what a dry run shows)
-- ============================================================================
\echo '== Registry rows whose namespaces change (action: rewrite, or UNUSABLE = left unchanged) =='
SELECT r.id,
       r.data->'namespaces'                     AS namespaces_before,
       pg_temp.bb_ns_list(r.data->'namespaces') AS namespaces_after,
       CASE WHEN jsonb_array_length(pg_temp.bb_ns_list(r.data->'namespaces')) = 0
            THEN 'UNUSABLE - left unchanged' ELSE 'rewrite' END AS action
FROM platform_tool_registry r
WHERE jsonb_typeof(r.data->'namespaces') = 'array'
  AND pg_temp.bb_ns_list(r.data->'namespaces') IS DISTINCT FROM r.data->'namespaces'
ORDER BY r.id;

\echo '== Namespace rows that are not a valid namespace path (they would be deleted) =='
SELECT n.id, n.data->>'path' AS path, n.data->>'toolCount' AS tool_count
FROM platform_tool_namespaces n
WHERE n.id !~ '^[a-z0-9-]+(/[a-z0-9-]+)*$'
ORDER BY n.id;

-- ============================================================================
-- Step 2: back up what is about to change (a row already backed up is not copied again)
-- ============================================================================
CREATE TABLE IF NOT EXISTS platform_tool_registry_backup_036 (LIKE platform_tool_registry INCLUDING DEFAULTS);
CREATE TABLE IF NOT EXISTS platform_tool_namespaces_backup_036 (LIKE platform_tool_namespaces INCLUDING DEFAULTS);

INSERT INTO platform_tool_registry_backup_036
SELECT r.*
FROM platform_tool_registry r
WHERE jsonb_typeof(r.data->'namespaces') = 'array'
  AND pg_temp.bb_ns_list(r.data->'namespaces') IS DISTINCT FROM r.data->'namespaces'
  AND jsonb_array_length(pg_temp.bb_ns_list(r.data->'namespaces')) > 0
  AND NOT EXISTS (SELECT 1 FROM platform_tool_registry_backup_036 b WHERE b.id = r.id);

INSERT INTO platform_tool_namespaces_backup_036
SELECT n.*
FROM platform_tool_namespaces n
WHERE n.id !~ '^[a-z0-9-]+(/[a-z0-9-]+)*$'
  AND NOT EXISTS (SELECT 1 FROM platform_tool_namespaces_backup_036 b WHERE b.id = n.id);

-- ============================================================================
-- Step 3: rewrite the namespaces of the rows that change
-- ============================================================================
UPDATE platform_tool_registry r
SET data = jsonb_set(r.data, '{namespaces}', pg_temp.bb_ns_list(r.data->'namespaces')),
    updated_at = NOW()
WHERE jsonb_typeof(r.data->'namespaces') = 'array'
  AND pg_temp.bb_ns_list(r.data->'namespaces') IS DISTINCT FROM r.data->'namespaces'
  AND jsonb_array_length(pg_temp.bb_ns_list(r.data->'namespaces')) > 0;

-- ============================================================================
-- Step 4: create the namespace rows of the new valid paths, if missing
-- (same fields the registry writes: path, displayName, parent, toolCount, tags, createdAt, lastUpdatedAt)
-- ============================================================================
INSERT INTO platform_tool_namespaces (id, data, updated_at)
SELECT p.path,
       jsonb_build_object(
         'path', p.path,
         'displayName', (SELECT string_agg(upper(left(t.seg, 1)) || substr(t.seg, 2), ' ' ORDER BY t.ord)
                         FROM unnest(string_to_array(p.path, '/')) WITH ORDINALITY AS t(seg, ord)),
         'parent', CASE WHEN p.path LIKE '%/%' THEN regexp_replace(p.path, '/[^/]*$', '') END,
         'toolCount', (SELECT count(*) FROM platform_tool_registry c WHERE jsonb_typeof(c.data->'namespaces') = 'array' AND c.data->'namespaces' ? p.path),
         'tags', '[]'::jsonb,
         'createdAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'lastUpdatedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
       ),
       NOW()
FROM (
  SELECT DISTINCT e.value #>> '{}' AS path
  FROM platform_tool_registry r
  JOIN platform_tool_registry_backup_036 b ON b.id = r.id
  CROSS JOIN LATERAL jsonb_array_elements(r.data->'namespaces') AS e(value)
  WHERE jsonb_typeof(r.data->'namespaces') = 'array' AND jsonb_typeof(e.value) = 'string'
) p
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- Step 5: delete the namespace rows that are not valid paths
-- ============================================================================
DELETE FROM platform_tool_namespaces WHERE id !~ '^[a-z0-9-]+(/[a-z0-9-]+)*$';

-- ============================================================================
-- Step 6: check. No row may still change, and no invalid namespace row may remain.
-- ============================================================================
DO $$
DECLARE
  still_changing integer;
  still_invalid  integer;
  unusable       integer;
BEGIN
  SELECT count(*) INTO still_changing
  FROM platform_tool_registry r
  WHERE jsonb_typeof(r.data->'namespaces') = 'array'
    AND pg_temp.bb_ns_list(r.data->'namespaces') IS DISTINCT FROM r.data->'namespaces'
    AND jsonb_array_length(pg_temp.bb_ns_list(r.data->'namespaces')) > 0;
  SELECT count(*) INTO still_invalid FROM platform_tool_namespaces WHERE id !~ '^[a-z0-9-]+(/[a-z0-9-]+)*$';
  SELECT count(*) INTO unusable
  FROM platform_tool_registry r
  WHERE pg_temp.bb_ns_list(r.data->'namespaces') = '[]'::jsonb
    AND r.data->'namespaces' <> '[]'::jsonb;

  RAISE NOTICE 'registry rows still changing: %, invalid namespace rows left: %, rows left UNUSABLE (need a person): %',
    still_changing, still_invalid, unusable;
  IF still_changing > 0 OR still_invalid > 0 THEN
    RAISE EXCEPTION 'Migration 036 failed its own check (still changing: %, invalid namespace rows: %)', still_changing, still_invalid;
  END IF;
END $$;

\echo '== Rows rewritten by migration 036 so far (from the backup table), before and after =='
SELECT b.id, b.data->'namespaces' AS namespaces_before, r.data->'namespaces' AS namespaces_after
FROM platform_tool_registry_backup_036 b
JOIN platform_tool_registry r ON r.id = b.id
ORDER BY b.id;

\if :{?dry_run}
  \echo 'DRY RUN: rolling back, nothing was changed'
  ROLLBACK;
\else
  COMMIT;
\endif
