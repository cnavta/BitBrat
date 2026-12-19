-- Sprint 381 (REQ-007): point the staging reflexes at registry IDs.
-- The reflex executor posts action.tool verbatim to tool-orchestrator POST /v1/tools/:tool, which looks
-- up the exact registry ID. Two rows name a registered tool in the old mcp_<name> form; the five OBS rows
-- name obs-* tools with no registry row and are left unchanged.
-- The caller appends COMMIT (apply) or ROLLBACK (dry run).
BEGIN;

CREATE TABLE IF NOT EXISTS reflexes_backup_s381 AS
  SELECT * FROM reflexes WHERE data->'action' ? 'tool';

UPDATE reflexes SET data = jsonb_set(data, '{action,tool}', '"mcp:counter.increment"'), updated_at = NOW()
  WHERE data->'action'->>'tool' = 'mcp_counter_increment';
UPDATE reflexes SET data = jsonb_set(data, '{action,tool}', '"mcp:bid.submit"'), updated_at = NOW()
  WHERE data->'action'->>'tool' = 'mcp_bid_submit';

-- Every tool-based reflex and whether its tool exists in the registry.
SELECT r.id, r.data->'action'->>'tool' AS tool, (t.id IS NOT NULL) AS in_registry
  FROM reflexes r LEFT JOIN platform_tool_registry t ON t.id = r.data->'action'->>'tool'
  WHERE r.data->'action' ? 'tool' ORDER BY in_registry DESC, r.id;
SELECT count(*) AS backup_rows FROM reflexes_backup_s381;
