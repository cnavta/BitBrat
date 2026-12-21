# BL-016: Staging Rollout (2026-12-19)

The human approved the staging write list (P-7, steps 1–10) on 2026-12-19 ("I have authenticated with gcloud. Please continue"). Every step below ran from the sprint worktree at commit `d74e7c0b` plus the overlay changes. The SSH wrapper used no ControlMaster (`-o ControlMaster=no -o ControlPath=none -o ConnectionAttempts=5 -o ServerAliveInterval=15`).

## Result

| Step | What | Result |
|---|---|---|
| Pre | `validate_deliverable.sh` (full) | 7 passed, 0 failed |
| Pre | `gcloud auth print-access-token` | OK |
| 1 | `.secure.staging/.env`, `gcp-credentials.json`: `cp -p` from main checkout | `cmp`: same (contents not read) |
| 2 | `env/staging/*` copied to worktree; `llm-bot.yaml` line 51 set to the chat profile (BL-014 diff); `tool-orchestrator.yaml` got `TOOL_NAMESPACE_SYNC: report` | Applied in the main checkout and the worktree; `diff -r` same |
| 3 | Backup tables | `platform_tool_registry_backup_s381_pre` 289 rows; `platform_tool_namespaces_backup_s381_pre` 32 rows |
| 4 | `npm run brat -- bit deploy --all --loki --context staging` | `Deployment complete: 20 succeeded, 0 failed`, exit 0 |
| 4 | Deployed code | sha256 of `namespace-sync.ts`: worktree `16d1862793899d2b…` = `/opt/bitbrat-staging` |
| 5 | Drift report (`report` mode) | `checked 318, drifted 283, applied 0`; matches the prediction exactly (below) |
| 6 | `TOOL_NAMESPACE_SYNC: apply` (both checkouts); `bit deploy tool-orchestrator --context staging` | 1 succeeded (17 s); 282 rows rewritten, 0 failed; recheck over all 318 rows: **0 drift** |
| 7 | Migration 037: dry run, apply, re-run | Dry run: 29 retire, 6 done, rolled back. Apply: 29 deleted, backup `platform_tool_registry_backup_037` (29). Re-run: 35 done, 0 deleted. Registry 318 → 289 |

Outputs: `bl-016-migration-037-staging.out.txt` (all three runs), `bl-016-drift-report.jsonl` (the 283 logged drifts), `bl-016-predict-drift.js` (the prediction).

## Drift Report vs Prediction

The prediction ran `driftOf` (compiled code) with the architecture.yaml resolver over the 289 pre-deploy rows (`platform_tool_registry_backup_s381_pre`): 289 drifted, 0 manual. Tally of the prediction:

| Count | From → to |
|---|---|
| 11–14 each, 19 services | `<service>` → `fleet/<service>` (204 `bit.*` rows) |
| 27 | old-name rows (e.g. `mcp:get_state`, `mcp:create_schedule`) → `unassigned/<service>` |
| 1 | `grockle` (`domain, domain/creative, domain/image, creative/image, ai/generation`) → `unassigned/composition` |
| 8 / 6 | `utility` → `chat/bidding` / `chat/counters` |
| 19 | tool-orchestrator own tools → `admin/tools`, `admin/compositions`, `admin/models`, `admin/diagnostics` |
| rest | `reflex` → `automation/reflexes`, `claim-check` → `data/claims`, Tavily → `research/web` |

Compared by ID with the 283 `tool_registry.namespace_drift` lines:

- **Logged but not predicted: 0.** For every logged ID, the expected namespaces and advertised name, and the actual namespaces, equal the prediction.
- **Predicted but not logged: 6.** These are the old own-tool rows (`internal:tool-orchestrator/tool.trace_request`, `tool.get_health`, `tool.get_metrics`, `tool.update_config`, `tool.advertisement.explain`, `model.get_metrics`). `syncOwnToolRows` deleted them at startup, before the sync ran, as designed (Sprint 75).
- The 35 new-name rows were created with their mapped namespaces and did not drift: 289 − 6 + 35 = 318 checked.

Namespace table after the report-mode start: `rows 74, removed 23, unlisted 25` (old paths still in use). After apply: 57 rows (5 group, 16 capability, 3 view, 3 holding, 30 holding children), none unlisted.

## Observations

1. **Apply mode syncs a row twice at startup.** In apply mode, tool discovery also syncs each rediscovered row (`syncNamespaces('apply', [existing])`, plan P-1). During the restart this ran at the same time as the startup sync, so the log shows 261 `namespace_sync_complete` lines (260 with `checked: 1`) and 509 `namespace_synced` lines for 282 rows. Both paths compute the same target, so the end state is correct (0 drift). Cost: duplicate writes and one info line per rediscovered row on every Bit restart.
2. **Connected MCP clients are not told about sync changes.** The apply sync rewrites namespaces without publishing a tool event, so llm-bot kept its pre-apply list. After the tool-removed event for `grockle` it refreshed to 15 tools, with no `chat/counters` tools. Restarting llm-bot gave `namespaces_connected` with 5 namespaces and 22 tools (BL-018). This is the "known gap" in the approval message, but it lasted until the restart, not a few minutes.
