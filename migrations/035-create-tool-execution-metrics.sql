-- Migration 035: Create tool_execution_metrics and tool_metrics_aggregates (DocumentStore collections)
-- Sprint 71 (sprint-71-ygjyxw), BL-010
--
-- Purpose:
--   tool_execution_metrics: one row per ToolGateway.execute outcome (success | error | denied |
--     unavailable) when tool.execution.metrics.enabled is on. No tool arguments or results are stored;
--     errorMessage is truncated to 500 characters. Raw rows are pruned after TOOL_METRICS_RETENTION_DAYS
--     (default 30). Schema of `data`: ToolExecutionMetric in
--     src/apps/tool-orchestrator-service/modules/metrics/tool-metrics-tracker.ts
--   tool_metrics_aggregates: one row per tool (id = toolId) with the current 1-hour window, 7 UTC daily
--     buckets, latency percentiles and an error breakdown, recomputed at most once per
--     TOOL_METRICS_AGGREGATE_INTERVAL_MS (default 60 s) per tool. Schema: ToolMetricsAggregate.
--
-- Why a migration: PostgresDocumentStore does not create tables.
--
-- Shape: DocumentStore generic shape (id text, data jsonb, created_at, updated_at), like bit_registry (034).
--
-- Indexes: expression indexes match the SQL PostgresDocumentStore generates for top-level fields
--   (data->>'field'). The per-tool aggregate query filters on toolId equality, which the composite index
--   serves; its timestamp filter is cast with ::timestamp (not index-able: the cast is not immutable)
--   and applies to the tool's rows only. The daily retention prune filters on timestamp alone.
--
-- Safety: idempotent (IF NOT EXISTS); additive; no data changes. Inert while the flag is off.
--
-- Apply:    ./migrations/apply_migration.sh 035-create-tool-execution-metrics.sql <env>
--           (staging: docker exec -i bitbrat-staging-postgres-1 psql -U bitbrat -d bitbrat -v ON_ERROR_STOP=1 < this file)
-- Rollback: DROP TABLE IF EXISTS tool_execution_metrics; DROP TABLE IF EXISTS tool_metrics_aggregates;
--           (disable tool.execution.metrics.enabled first)

CREATE TABLE IF NOT EXISTS tool_execution_metrics (
  id         TEXT PRIMARY KEY,
  data       JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tool_execution_metrics_tool_ts
  ON tool_execution_metrics ((data ->> 'toolId'), (data ->> 'timestamp'));

CREATE INDEX IF NOT EXISTS idx_tool_execution_metrics_ts
  ON tool_execution_metrics ((data ->> 'timestamp'));

CREATE TABLE IF NOT EXISTS tool_metrics_aggregates (
  id         TEXT PRIMARY KEY,
  data       JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tool_metrics_aggregates_last_updated
  ON tool_metrics_aggregates ((data ->> 'lastUpdated'));
