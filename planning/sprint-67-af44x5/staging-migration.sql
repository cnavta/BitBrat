-- Sprint 67 Staging Migration
-- Tool Namespacing Foundation - Database Setup
-- Run this script in staging PostgreSQL database

-- ============================================================================
-- STEP 1: Create GIN Index for JSONB Array Queries
-- ============================================================================

-- Create GIN index on namespaces field (REQUIRED for performance)
CREATE INDEX IF NOT EXISTS idx_tool_registry_data_namespaces
ON platform_tool_registry USING GIN ((data->'namespaces'));

-- Verify index was created
SELECT
  schemaname,
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE indexname = 'idx_tool_registry_data_namespaces';

-- Expected output:
-- schemaname | tablename              | indexname                            | indexdef
-- -----------|------------------------|--------------------------------------|----------
-- public     | platform_tool_registry | idx_tool_registry_data_namespaces   | CREATE INDEX idx_tool_registry_data_namespaces ON public.platform_tool_registry USING gin ((data -> 'namespaces'::text))

-- ============================================================================
-- STEP 2: Pre-Backfill Validation
-- ============================================================================

-- Check current state: How many tools exist?
SELECT COUNT(*) as total_tools FROM platform_tool_registry;

-- How many tools already have namespaces?
SELECT
  COUNT(*) FILTER (WHERE data->'namespaces' IS NOT NULL AND jsonb_array_length(data->'namespaces') > 0) as with_namespaces,
  COUNT(*) FILTER (WHERE data->'namespaces' IS NULL OR jsonb_array_length(data->'namespaces') = 0) as without_namespaces,
  COUNT(*) as total
FROM platform_tool_registry;

-- Expected output (before backfill):
-- with_namespaces | without_namespaces | total
-- ----------------|--------------------|---------
-- 0               | 505                | 505

-- ============================================================================
-- STEP 3: Post-Backfill Validation Queries
-- ============================================================================
-- (Run these AFTER executing the backfill script)

-- Verify all tools have namespaces
SELECT COUNT(*) as tools_without_namespaces
FROM platform_tool_registry
WHERE data->'namespaces' IS NULL
   OR jsonb_array_length(data->'namespaces') = 0;
-- Expected: 0

-- Check namespace distribution (top 20)
SELECT
  jsonb_array_elements_text(data->'namespaces') as namespace,
  COUNT(*) as tool_count
FROM platform_tool_registry
GROUP BY namespace
ORDER BY tool_count DESC
LIMIT 20;

-- Check for tools in 'uncategorized' namespace (target: 0)
SELECT COUNT(*) as uncategorized_tools
FROM platform_tool_registry
WHERE data->'namespaces' @> '["uncategorized"]'::jsonb;
-- Expected: 0

-- Verify namespace metadata table was populated
SELECT COUNT(*) as namespace_count FROM platform_tool_namespaces;
-- Expected: 30-50 unique namespaces

-- Check top namespaces by tool count
SELECT
  data->>'path' as namespace_path,
  data->>'displayName' as display_name,
  (data->>'toolCount')::int as tool_count
FROM platform_tool_namespaces
ORDER BY (data->>'toolCount')::int DESC
LIMIT 10;

-- ============================================================================
-- STEP 4: Performance Validation
-- ============================================================================

-- Update statistics for query planner
ANALYZE platform_tool_registry;

-- Test array-overlap query performance (should use GIN index)
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform/admin', 'domain/creative'];

-- Expected output should include:
-- - "Bitmap Index Scan using idx_tool_registry_data_namespaces"
-- - Execution Time: < 50ms

-- Test array-prefix-match query performance
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM platform_tool_registry
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem
  WHERE elem = 'platform' OR elem LIKE 'platform/%'
);

-- Expected output:
-- - Execution Time: < 100ms

-- Check index size
SELECT
  pg_size_pretty(pg_relation_size('idx_tool_registry_data_namespaces')) as index_size,
  pg_size_pretty(pg_relation_size('platform_tool_registry')) as table_size;

-- Expected index size: ~100-500KB for 505 tools

-- ============================================================================
-- STEP 5: Integration Test Validation
-- ============================================================================

-- These queries match the integration test expectations
-- Use to verify test coverage after backfill

-- Test 1: Array overlap - matching namespaces
SELECT COUNT(*) FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform/admin'];
-- Should return tools with platform/admin namespace

-- Test 2: Array overlap - no overlap
SELECT COUNT(*) FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['nonexistent/namespace'];
-- Should return 0

-- Test 3: Array prefix match - exact match
SELECT COUNT(*) FROM platform_tool_registry
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem
  WHERE elem = 'platform'
);
-- Should return tools with exactly 'platform' namespace

-- Test 4: Array prefix match - hierarchical
SELECT COUNT(*) FROM platform_tool_registry
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem
  WHERE elem = 'platform' OR elem LIKE 'platform/%'
);
-- Should return all tools with 'platform', 'platform/admin', 'platform/config', etc.

-- ============================================================================
-- ROLLBACK (if needed)
-- ============================================================================

-- WARNING: This will remove all namespace data
-- Only use if backfill needs to be re-run from scratch

/*
-- Remove namespaces from all tools
UPDATE platform_tool_registry
SET data = data - 'namespaces';

-- Drop namespace metadata table
DROP TABLE IF EXISTS platform_tool_namespaces;

-- Drop GIN index
DROP INDEX IF EXISTS idx_tool_registry_data_namespaces;
*/

-- ============================================================================
-- SUCCESS CRITERIA
-- ============================================================================

-- ✓ GIN index created and verified
-- ✓ All tools have namespaces (0 without namespaces)
-- ✓ Zero tools in 'uncategorized' namespace (or < 5 acceptable)
-- ✓ Namespace metadata table populated (30-50 entries)
-- ✓ Array overlap queries execute < 50ms
-- ✓ Array prefix queries execute < 100ms
-- ✓ EXPLAIN ANALYZE shows "Bitmap Index Scan"
-- ✓ Statistics updated via ANALYZE
