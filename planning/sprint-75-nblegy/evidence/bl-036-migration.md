# BL-036 — Migration 036 applied on staging

**Date**: 2026-12-12 · **Request**: REQ-010 ("Please apply"), under human decision H14 (apply only if the dry run shows exactly the two Tavily rows) · **Result**: applied; verified read only afterwards

## Order of events
| Step | What | Result |
|---|---|---|
| 1 | Read-only pre-check (REQ-009): registry rows whose `data->'namespaces'` holds a value outside the namespace pattern | 2 rows: `mcp:tavily-extract`, `mcp:tavily-search`, both `["Tavily Web Search"]`; no backup tables |
| 2 | The normalising code is on staging before the apply (the "no older writer can restore it" condition): tool-orchestrator was deployed by the human on 2026-12-12; `src/apps/tool-orchestrator-service.ts` hash equals the worktree's, and `/workspace/dist/apps/tool-orchestrator-service/modules/registry/tool-registry.js` and `dist/common/mcp/namespace-endpoints.js` contain `normalizeNamespacePath` | holds |
| 3 | State before: `platform_tool_registry` 289 rows, `platform_tool_namespaces` 31 rows, `tavily-web-search` namespace row absent | recorded |
| 4 | **Dry run**: `docker exec -i bitbrat-staging-postgres-1 psql -U bitbrat -d bitbrat -v ON_ERROR_STOP=1 -v dry_run=1 < migrations/036-normalize-tool-namespaces.sql` | exit 0, "DRY RUN: rolling back, nothing was changed", ROLLBACK. Rows listed: exactly `mcp:tavily-extract` and `mcp:tavily-search`, `["Tavily Web Search"]` to `["tavily-web-search"]`, action rewrite; namespace rows to delete: 0; UNUSABLE: 0; **one namespace row created** (`tavily-web-search`, the new path of the two rewritten rows) |
| 5 | Read-only check after the dry run | no backup tables, 289 rows, 31 namespace rows: the rollback left nothing |
| 6 | **Applied** with the same command without `dry_run` | exit 0, same listing, `COMMIT` |
| 7 | Read-only verification | below |

The condition "exactly the two rows" holds: no other registry row changed, none was UNUSABLE, no namespace row was deleted. The one created namespace row is the migration's step 4 for the new path of those same two rows; I treated it as part of the approved change and record it here.

## State after
| Check | Result |
|---|---|
| Registry rows | 289 (unchanged) |
| Rows with an invalid namespace | **0** |
| `mcp:tavily-extract`, `mcp:tavily-search` | `["tavily-web-search"]` |
| `platform_tool_namespaces` | 32 rows (31 plus `tavily-web-search`) |
| Backup tables | `platform_tool_registry_backup_036` 2 rows (the old values), `platform_tool_namespaces_backup_036` 0 rows. Kept; the rollback recipe is in the header of the migration file |
| Checked right after the apply and again at about 15:52 UTC, roughly two registry refresh cycles later (the orchestrator refreshes every 60 s) | the rows are still normalised, so nothing rewrote the old value. The orchestrator logged `tool_registry.tool_updated` for the Tavily rows at 15:49:56 (its health updater, both tools `unhealthy` as before: no live connection); that write went through the normalising writer |

## Not shown
- That `/mcp/tavily-web-search` now lists the two tools: it needs an authenticated MCP client; BL-042 and BL-037 check the serving paths.
- Migration files are not synced by a deploy (known), so the file was piped from the worktree; staging has no migration-tracking table, so nothing records that 036 ran except the backup tables.

Raw outputs: `/tmp/s75/out/mig036-dry.txt`, `mig036-apply.txt`, `mig036-before.txt`, `mig036-after.txt` (not committed; their content is in the table above).
