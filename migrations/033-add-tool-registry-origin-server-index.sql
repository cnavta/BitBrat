-- Migration 033: Index tool registry by origin MCP server (nested JSONB path)
-- Sprint 70 (sprint-70-5nkkqh), BL-012
--
-- Purpose:
--   Support server-side lookup of a Bit's tools by origin, used by tool-orchestrator's
--   bit.started.v1 / bit.stopped.v1 handlers (and Sprint 71 heartbeat processing):
--
--     store.query('platform_tool_registry', {
--       filters: [{ field: 'sourceMetadata.mcpServer.name', operator: '==', value: bitName }],
--     })
--
--   PostgresDocumentStore compiles that dotted field to:
--     data#>>'{sourceMetadata,mcpServer,name}' = $1
--   This expression index matches that SQL exactly.
--
-- Schema: DocumentStore generic shape (id TEXT, data JSONB, created_at, updated_at).
--   Verified live on staging 2026-11-30. Migration 024's typed-column definition is stale.
--
-- Safety:
--   - Idempotent (IF NOT EXISTS).
--   - Guarded: skips with a NOTICE if the table or its `data` JSONB column is absent,
--     so it is safe on fresh environments where the registry table has not been created.
--   - Non-destructive; no data changes.
--
-- Apply:   ./migrations/apply_migration.sh 033-add-tool-registry-origin-server-index.sql <env>
-- Rollback: DROP INDEX IF EXISTS idx_platform_tool_registry_origin_server;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'platform_tool_registry'
      AND column_name = 'data'
      AND data_type = 'jsonb'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_platform_tool_registry_origin_server
      ON platform_tool_registry ((data #>> '{sourceMetadata,mcpServer,name}'));
    RAISE NOTICE 'Migration 033: idx_platform_tool_registry_origin_server ensured';
  ELSE
    RAISE NOTICE 'Migration 033: platform_tool_registry(data jsonb) not found; skipping';
  END IF;
END
$$;
