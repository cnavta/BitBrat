-- Migration 034: Create bit_registry (DocumentStore collection)
-- Sprint 70 (sprint-70-5nkkqh), BL-005
--
-- Purpose:
--   tool-orchestrator records each Bit's lifecycle here (id = bitName) when handling
--   internal.bit.started.v1 / internal.bit.stopped.v1: current instanceId, endpoints, status,
--   restart count. Used for restart detection and stale-event guards.
--   Schema of `data`: BitRegistryDocument in
--   src/apps/tool-orchestrator-service/modules/lifecycle/bit-lifecycle-coordinator.ts
--
-- Why a migration: PostgresDocumentStore does not create tables, and staging has no
--   bit_registry table (verified 2026-11-30).
--
-- Shape: DocumentStore generic shape, matching platform_tool_registry on staging
--   (id text, data jsonb, created_at, updated_at).
--
-- Safety: idempotent (IF NOT EXISTS); additive; no data changes.
--
-- Apply:    ./migrations/apply_migration.sh 034-create-bit-registry.sql <env>
-- Rollback: DROP TABLE IF EXISTS bit_registry;   (lifecycle discovery must be disabled first)

CREATE TABLE IF NOT EXISTS bit_registry (
  id         TEXT PRIMARY KEY,
  data       JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bit_registry_status
  ON bit_registry ((data ->> 'status'));
