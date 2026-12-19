-- Migration 037: Retire the registry rows of renamed tools
-- Sprint 381 (sprint-381-td8yje), BL-013, technical-architecture.md 4.1 and 5.3, execution-plan.md P-2
--
-- Purpose:
--   Sprint 381 renamed 35 platform tools in their source (for example get_state -> state.get). After the deploy,
--   discovery writes a row for each new name, but it never deletes rows: the old row (mcp:get_state) would stay in
--   platform_tool_registry, stay advertised, and fail when called. This migration deletes the old rows.
--
-- The list (old ID -> replacement ID) is explicit; nothing is matched by pattern.
--   29 rows discovered from Bits:            mcp:<old name>                       -> mcp:<new name>
--    6 tool-orchestrator own-tool rows:      internal:tool-orchestrator/<old>     -> internal:tool-orchestrator/<new>
--      (tool-orchestrator's startup sync already deletes these; they are listed so the migration is complete)
-- Not in the list:
--   grockle (composition) is replaced by image.generate_with_notes in BL-017, after its replacement exists.
--   mcp:tavily-search and mcp:tavily-extract keep their IDs; only their advertised names change (`as:`).
--
-- Rules, in one transaction:
--   1. Lists every pair with its state: retire (old and replacement both exist), done (old already gone),
--      or MISSING-REPLACEMENT (old exists, replacement does not).
--   2. If any pair is MISSING-REPLACEMENT, fails and rolls back: the new tool has not been discovered yet (deploy
--      first, wait for discovery), and deleting the old row would leave no tool at all.
--   3. Copies the rows it is about to delete into platform_tool_registry_backup_037 (a row already there is not
--      copied again, so a second run never overwrites the first run's copy).
--   4. Deletes the old rows whose replacement exists.
--   5. Checks that no listed old row with a replacement is left.
--
-- Idempotent: a second run finds every pair `done` and deletes nothing. Touches no row outside the list.
--
-- Schema: DocumentStore generic shape (id TEXT, data JSONB, created_at, updated_at); see migration 033.
--
-- Apply (after the deploy and after discovery has written the new rows; dry run first, it rolls back):
--   psql -v ON_ERROR_STOP=1 -v dry_run=1 -f migrations/037-retire-renamed-tools.sql
--   psql -v ON_ERROR_STOP=1 -f migrations/037-retire-renamed-tools.sql
-- Do not use --single-transaction: the file has its own BEGIN and COMMIT / ROLLBACK.
-- tool-orchestrator refreshes its registry cache every 60 seconds, so the change shows within a minute.
--
-- Rollback (only needed after a committed run):
--   INSERT INTO platform_tool_registry SELECT * FROM platform_tool_registry_backup_037 ON CONFLICT (id) DO NOTHING;
--   DROP TABLE platform_tool_registry_backup_037;

BEGIN;

CREATE TEMP TABLE bb_retire_037 (old_id text PRIMARY KEY, new_id text NOT NULL) ON COMMIT DROP;
INSERT INTO bb_retire_037 (old_id, new_id) VALUES
  -- chat (BL-009)
  ('mcp:generate_image',                                    'mcp:image.generate'),
  ('mcp:start_story',                                       'mcp:story.start'),
  ('mcp:get_current_scene',                                 'mcp:story.get_scene'),
  ('mcp:process_action',                                    'mcp:story.take_action'),
  ('mcp:commit_scene',                                      'mcp:story.save_scene'),
  ('mcp:update_world_state',                                'mcp:story.update_world'),
  ('mcp:bid.getMax',                                        'mcp:bid.highest'),
  ('mcp:bid.getMin',                                        'mcp:bid.lowest'),
  ('mcp:bid.getClosest',                                    'mcp:bid.closest'),
  -- data and automation (BL-010)
  ('mcp:get_state',                                         'mcp:state.get'),
  ('mcp:get_state_prefix',                                  'mcp:state.list'),
  ('mcp:propose_mutation',                                  'mcp:state.propose'),
  ('mcp:create_schedule',                                   'mcp:schedule.create'),
  ('mcp:get_schedule',                                      'mcp:schedule.get'),
  ('mcp:list_schedules',                                    'mcp:schedule.list'),
  ('mcp:update_schedule',                                   'mcp:schedule.update'),
  ('mcp:delete_schedule',                                   'mcp:schedule.delete'),
  ('mcp:create_rule',                                       'mcp:rule.create'),
  ('mcp:get_rule',                                          'mcp:rule.get'),
  ('mcp:list_rules',                                        'mcp:rule.list'),
  ('mcp:event_stream_analyzer.observer.create',             'mcp:observer.create'),
  ('mcp:event_stream_analyzer.observer.update',             'mcp:observer.update'),
  ('mcp:event_stream_analyzer.observer.remove',             'mcp:observer.remove'),
  ('mcp:event_stream_analyzer.observer.list',               'mcp:observer.list'),
  ('mcp:event_stream_analyzer.observer.status',             'mcp:observer.status'),
  ('mcp:event_stream_analyzer.metrics.get',                 'mcp:observer.metrics'),
  -- admin (BL-011)
  ('mcp:ban_user',                                          'mcp:user.ban'),
  ('mcp:update_user',                                       'mcp:user.update'),
  ('mcp:create_api_token',                                  'mcp:token.create'),
  ('internal:tool-orchestrator/tool.trace_request',         'internal:tool-orchestrator/tool.trace'),
  ('internal:tool-orchestrator/tool.get_health',            'internal:tool-orchestrator/tool.health'),
  ('internal:tool-orchestrator/tool.get_metrics',           'internal:tool-orchestrator/tool.invocations'),
  ('internal:tool-orchestrator/tool.update_config',         'internal:tool-orchestrator/tool.configure'),
  ('internal:tool-orchestrator/tool.advertisement.explain', 'internal:tool-orchestrator/tool.explain'),
  ('internal:tool-orchestrator/model.get_metrics',          'internal:tool-orchestrator/model.metrics');

CREATE TEMP VIEW bb_retire_037_state AS
SELECT m.old_id, m.new_id,
       (o.id IS NOT NULL) AS old_exists,
       (n.id IS NOT NULL) AS new_exists,
       CASE WHEN o.id IS NULL THEN 'done'
            WHEN n.id IS NULL THEN 'MISSING-REPLACEMENT'
            ELSE 'retire' END AS action
FROM bb_retire_037 m
LEFT JOIN platform_tool_registry o ON o.id = m.old_id
LEFT JOIN platform_tool_registry n ON n.id = m.new_id;

-- ============================================================================
-- Step 1: list every pair (read-only; this is what a dry run shows)
-- ============================================================================
\echo '== Renamed tools: retire = delete the old row, done = already gone, MISSING-REPLACEMENT = stop =='
SELECT old_id, new_id, action FROM bb_retire_037_state ORDER BY action, old_id;

-- ============================================================================
-- Step 2: refuse when a replacement is missing
-- ============================================================================
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(old_id || ' -> ' || new_id, ', ' ORDER BY old_id) INTO missing
  FROM bb_retire_037_state WHERE action = 'MISSING-REPLACEMENT';
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 037: replacement row missing for %. Deploy the renamed services and wait for discovery, then run again.', missing;
  END IF;
END $$;

-- ============================================================================
-- Step 3: back up the rows about to be deleted (a row already backed up is not copied again)
-- ============================================================================
CREATE TABLE IF NOT EXISTS platform_tool_registry_backup_037 (LIKE platform_tool_registry INCLUDING DEFAULTS);

INSERT INTO platform_tool_registry_backup_037
SELECT r.*
FROM platform_tool_registry r
JOIN bb_retire_037_state s ON s.old_id = r.id AND s.action = 'retire'
WHERE NOT EXISTS (SELECT 1 FROM platform_tool_registry_backup_037 b WHERE b.id = r.id);

-- ============================================================================
-- Step 4: delete the old rows whose replacement exists
-- ============================================================================
DELETE FROM platform_tool_registry r
USING bb_retire_037 m
WHERE r.id = m.old_id
  AND EXISTS (SELECT 1 FROM platform_tool_registry n WHERE n.id = m.new_id);

-- ============================================================================
-- Step 5: check
-- ============================================================================
DO $$
DECLARE
  left_over integer;
  backed_up integer;
BEGIN
  SELECT count(*) INTO left_over FROM bb_retire_037_state WHERE action <> 'done';
  SELECT count(*) INTO backed_up FROM platform_tool_registry_backup_037 b JOIN bb_retire_037 m ON m.old_id = b.id;
  RAISE NOTICE 'old rows left: %, old rows in platform_tool_registry_backup_037: %', left_over, backed_up;
  IF left_over > 0 THEN
    RAISE EXCEPTION 'Migration 037 failed its own check (% listed old rows left)', left_over;
  END IF;
END $$;

\if :{?dry_run}
  \echo 'DRY RUN: rolling back, nothing was changed'
  ROLLBACK;
\else
  COMMIT;
\endif
