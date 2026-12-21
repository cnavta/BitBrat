# BL-018: Staging Acceptance (2026-12-19)

All SQL ran with `PGOPTIONS='-c default_transaction_read_only=on'`.

## Registry and Namespace Table

| Check | Result |
|---|---|
| Rows | 289 (after migration 037) |
| `fleet/<origin>` rows | 204 |
| `unassigned/*` rows | 0 |
| Manual rows | 0 |
| Rows with `advertisedName` | 2: `mcp:tavily-search` → `web.search`, `mcp:tavily-extract` → `web.extract` |
| Drift (compiled `driftOf` over all rows) | 0 of 318 after apply (before migration 037) |
| `platform_tool_namespaces` | 57 rows: 5 group, 16 capability, 3 view, 3 holding, 30 holding children; none unlisted |

Functional rows per namespace: admin/compositions 6, admin/diagnostics 9 (view), admin/identity 3, admin/models 4, admin/tools 9, automation/observers 6, automation/reflexes 6, automation/routing 3, automation/schedules 5, chat/bidding 8, chat/counters 6, chat/creative 2, chat/memory 1 (view), chat/moderation 1 (view), chat/story 5, data/claims 6, data/state 3, research/web 2.

## Endpoints

| Endpoint | `tools/list` |
|---|---|
| root `/mcp` | 289 |
| `/mcp/chat/creative` | image.generate, image.generate_with_notes |
| `/mcp/chat/story` | story.start, story.get_scene, story.take_action, story.save_scene, story.update_world |
| `/mcp/chat/bidding` | bid.create, bid.submit, bid.list, bid.close, bid.results, bid.highest, bid.lowest, bid.closest |
| `/mcp/chat/counters` | counter.create, counter.get, counter.increment, counter.list, counter.snapshot, counter.delete |
| `/mcp/chat/memory` | state.get |

`tool.explain {toolId: image.generate_with_notes, endpoint: ns:chat/story}` → `omitted`, `not-in-namespace`, detail `namespaces: [chat/creative]`.

## llm-bot

- At deploy (15:32Z, before apply): `namespaces_connected` 5 namespaces, `failed: []`, **10 tools**: rows that kept their names still had old namespaces.
- After apply: no refresh from the sync. The refresh triggered by the `grockle` removal event gave 15 tools (no `chat/counters`). See BL-016 observation 2.
- After `docker restart bitbrat-staging-llm-bot-1` (15:42Z): `namespaces_connected` `["chat/creative","chat/story","chat/bidding","chat/counters","chat/memory"]`, `failed: []`, **totalTools 22**. Matches the plan.

## Chat and Tool-Argument Checks

| Check | Correlation | Result |
|---|---|---|
| `tool-args-check.js --context staging --verify-logs` | `fa3a4b17-…` | PASS: reply in 7.3 s naming the counter; logged `mcp_server.tool_execution_via_namespace_endpoint mcp:counter.get toolArgsKeys ["key","name","scopeType","scopeValue"]` |
| `@BitBrat which open bids are there right now?` | `a473d211…` | `mcp:bid.list` success; reply "There are no open bids right now." |
| `@BitBrat please draw me a picture … using my notes` | `46885785…` | `image.generate_with_notes` returned an error (BL-017 finding 2); the model then called `mcp:state.get` and `mcp:image.generate` itself and replied with an image URL |

## Reflexes

| Text | Reflex tool | Result |
|---|---|---|
| `!ping` | none (text reply) | `reflex.executed.v1`, egress published |
| `!crash` | `mcp_counter_increment` | **404** `Tool not found: mcp_counter_increment` → `reflex.failed.v1` |
| `!bid 5` | `mcp_bid_submit` | **404** `Tool not found: mcp_bid_submit` → `reflex.failed.v1` |

This failure predates the sprint. The reflex executor (`src/services/reflex/tool-executor.ts:131`, unchanged since Sprint 61) posts the stored tool name verbatim to `POST /v1/tools/:tool`, and tool-orchestrator looks it up by exact registry ID. The IDs were `mcp:counter.increment` and `mcp:bid.submit` before this deploy (`platform_tool_registry_backup_s381_pre`) and still are. The pre-deploy backup has no row with an ID of the form `mcp_<name>`, and this sprint changed no reflex code. All 7 tool-based reflex rows on staging use the `mcp_<name>` form, and none resolve: `!bid`, `!crash`, `!biff`/`!powned`, `!fail`, `!quack`, `!wat` (the OBS ones name `mcp_obs-*` tools, which have no rows at all). Loki has no reflex tool invocations in the previous 3 days.

## Reflexes After the Fix (REQ-007: the human chose "fix the names")

`bl-018-reflex-tool-ids.sql` (dry run, then apply; output `bl-018-reflex-tool-ids.out.txt`): backup `reflexes_backup_s381` (all 7 tool-based rows); `!crash` now names `mcp:counter.increment`, `!bid` names `mcp:bid.submit`. The reflex service polls Postgres every 10 s, so no restart.

| Text | Reflex tool | Result |
|---|---|---|
| `!crash` | `mcp:counter.increment` | `reflex.executed.v1`; counter `star_citizen_crashes_this_patch` 0 → 1 (test side effect, left in place) |
| `!bid 5` | `mcp:bid.submit` | `reflex.executed.v1`; tool-orchestrator `bid.submit` success (`isError: false`); a test bid of 5 by `api-gateway:brat-dev-mcp:chat` in session `current` |

Not changed: the 5 OBS reflexes (`!biff`, `!powned`, `!fail`, `!quack`, `!wat`) name `mcp_obs-*` tools that have no registry rows at all, so renaming cannot make them work.

## Image Chat After the Fix

See `bl-017-composition.md`: the chat check now gets its image URL from `image.generate_with_notes` itself, with one image generated.
