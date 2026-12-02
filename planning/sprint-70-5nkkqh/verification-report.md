# Verification Report: sprint-70-5nkkqh (Event-Driven Tool Discovery Foundation)

**Result**: All 14 backlog items reconciled (BL-013 added by REQ-009, BL-014 by REQ-010). The sprint branch is deployed to staging with both flags ON (`bit deploy --all --loki --context staging`, REQ-008). Lifecycle scenarios 1–5 passed on live staging. Scenario 6 (flags off) was waived on staging by the human (REQ-007) and is covered by tests. Two defects found on staging were fixed, unit-tested, and re-verified on staging: api-gateway emitted no `started` (§3.1), and a concurrent started/stopped race in the coordinator (§3.3). The legacy registration subscription now acks (BL-013, §3.2). llm-bot, which had failed every request on staging since 2026-11-30 (before Sprint 70), replies again: tool names are bounded at 128, tool-orchestrator hides disabled and non-lifecycle-deprecated tools, and the 367 self-import rows were deprecated (BL-014, §3.4) and later deleted (REQ-011).
**Completion**: the human declared "Sprint complete" on 2026-12-02; status `complete`, completionMode `normal` (REQ-013).
**Branch**: `feature/sprint-70-5nkkqh-sprint-70-event-driven-tool-di` · **Validation**: `planning/sprint-70-5nkkqh/validate_deliverable.sh` (see §2)

## 1. Backlog Reconciliation

| ID | Title (short) | Status | Evidence | Notes |
|---|---|---|---|---|
| BL-014 | Restore llm-bot replies: bound LLM tool names, hide disabled/non-lifecycle-deprecated tools, deprecate self-import rows | done | `20867e81`, `a6046333`, `47c411ca`; 7 + 4 tests (fail on the old code); staging deploys 5–6 and live chat replies (§3.4) | Amendment A2 (REQ-010); outage predates Sprint 70 |
| BL-013 | Ack `internal.mcp.registration.v1`; guard all `onMessage` handlers | done | `3836cf90`; 6 handler tests + source guard; staging JetStream consumer state (§3.2) | Amendment A1 (REQ-009) |
| BL-012 | DocumentStore nested-path queries + origin index | done | `cec9cf77`; 52 tests; staging SQL parity; migration 033 applied | Single-segment SQL byte-identical |
| BL-001 | Lifecycle event contract, guard, topics, schema | done | `c3284b15`; 13 tests | Restarted/heartbeat types reserved, not emitted |
| BL-002 | Feature flags | done | `c3284b15`; 7 tests | Delivered via env overlays (listing in `architecture.yaml` env makes keys required) |
| BL-003 | Bit base class publishes started/stopped | done | `7d10b78c`, `59d71221`; 13 tests + source guard | `59d71221` fixes the api-gateway gap found on staging (§3.1) |
| BL-004 | Circular self-import guard (all paths) | done | `6379787f`; staging: `skipping_self` on all 3 paths, 0 new self rows | |
| BL-005 | `bit.started` handling, `bit_registry`, restart detection, reactivation | done | `bedb424f`; 20 coordinator tests; migration 034 applied; staging scenarios 1–3 | |
| BL-006 | `bit.stopped` handling, deprecation, adapter no-op unregister | done | `45aaf243`, `82b8cba1`; staging scenarios 2–3 (no TypeError on disconnect) | `82b8cba1` fixes the started/stopped race found on staging (§3.3) |
| BL-007 | Dual-path parity; `mcpAuth` on started | done | `3a12fecc`; 8 parity tests; staging scenario 5 | |
| BL-008 | Docs | done | `f0172915` | Guide updated in this closeout for staging findings |
| BL-009 | `validate_deliverable.sh` | done | `f0172915`; §2 | |
| BL-010 | Staging end-to-end validation | done | §3 | Deploy path changed to `--all --loki` (REQ-008); scenario 6 waived (REQ-007) |
| BL-011 | Closeout artifacts and handoff | done | this report, `retro.md`, `key-learnings.md`, `publication.yaml` | Branch push is recorded in `publication.yaml` |

Every `done` item has acceptance evidence in `backlog.yaml`. No items are `blocked`, `deferred` or `cancelled`.

## 2. Validation (`validate_deliverable.sh`)

Final run 2026-12-01 at head `47c411ca` plus closeout docs: **Passed 27, Failed 0, Warnings 0** (the earlier run at `82b8cba1` also passed 27/0/0). The checks cover artifacts (8), contracts (12: event constants, runtime guard, manifest flags, topic registry, topic catalog, guide, flags not required, JSON schema valid, backlog statuses valid), build (`npm run build`), `brat config validate`, ESLint on all Sprint 70 files, the targeted Sprint 70 suites, and the full `npx jest`.

Full suite at head `60f1eefe` (`npx jest --maxWorkers=4`): **468 suites passed, 0 failed** (38 skipped); **4932 tests passed** (316 skipped, 42 todo). BL-014 added 2 suites and 11 tests. Agent-dev e2e residue was removed afterward (FOLLOW-006).

The script's §2.6 steps "start local runtime / health checks / deploy dry-run" are replaced by the staging E2E (§3). `bit deploy --dry-run` is not side-effect-free on remote contexts (§5), so it is deliberately excluded.

## 3. Staging End-to-End (BL-010)

**Environment**: staging (`ssh root@staging.bitbrat.lan`), 19 Bits plus infrastructure, NATS JetStream, PostgreSQL (`bitbrat-staging-postgres-1`).
**Setup**: migrations 033/034 applied via psql (no migration tracking on staging). `env/staging/global.yaml` sets `ENABLE_BIT_LIFECYCLE_EVENTS: true`; new `env/staging/tool-orchestrator.yaml` sets `ENABLE_LIFECYCLE_TOOL_DISCOVERY: true`. Deployed with `npm run brat -- bit deploy --all --loki --context staging` (2026-12-01 14:38–14:47Z: 19 succeeded, 0 failed). Flags verified in container env for tool-orchestrator, utility, reflex and scheduler.
**Baseline (pre-deploy, read-only)**: 626 tools, all active, 21 origins. 367 rows have origin `tool-orchestrator` (pre-existing self-import corruption). 22 `service_registry` records. No `bit_registry` table.

| # | Scenario | Result | Evidence |
|---|---|---|---|
| 1 | Fresh deploy | **Pass** (after fix §3.1) | 17 `started_received`, 17 `bit_registry` docs (all active, `restartCount` 0). `server_record_current` ×17, so no redundant reconnects. All tools active. The first run showed api-gateway missing (§3.1). |
| 2 | Restart utility (`docker restart`) | **Pass** | Timeline: shutdown 14:51:04.553 → `stopped` published .588 → `tools_deprecated` count 25 (.600) → watcher disconnect via no-op unregister (no TypeError) → new process `started` 14:51:15.490 → `restart_detected` (`restartCount` 1, `previousInstanceId` d4bce7eb) → `server_record_upserted` forced → `tools_reactivated` 25 (.502) → watcher reconnect 14:51:19. Old path logged `registration.unchanged` (correctly skipped). DB: 25/25 active with `lifecycle.instanceId` = new instance; server record active with the `Authorization` reference; 626 tools / 626 ids. |
| 3 | Stop scheduler (`docker stop`) | **Pass** | `stopped` published 27 ms into shutdown → `tools_deprecated` 16. DB while stopped: 16 scheduler tools `deprecated`, `lifecycle.deprecatedBy=bit.stopped`, still present (626 total); the other 610 active; `bit_registry` stopped; server record inactive. `docker start`: `restart_detected`, `tools_reactivated` 16, reconnected; 626/626 active. |
| 4 | Circular import (restart tool-orchestrator) | **Pass** | Old process: `stopped` published, then its own consumer logged `skipping_self`. New process: `skipping_self` on `registry-watcher`, `internal.mcp.registration.v1`, `internal.bit.started.v1`; 0 connection attempts to itself. Self rows remain 367; max `importedAt` 2026-11-30T04:23:52Z (0 self imports since deploy); no `bit_registry` doc for tool-orchestrator. |
| 5 | Dual-path parity | **Pass** | Per-origin counts for all 21 origins identical to the pre-deploy baseline; 626 tools, 626 unique ids, 0 new imports. All 14 duplicate canonical-name groups predate the deploy (no imports since 2026-11-30). |
| 6 | Flags off | **Waived on staging** (REQ-007) | Covered by unit tests: flag-off publishes nothing (`base-server-lifecycle-events`), no lifecycle subscriptions (`bit-lifecycle.test.ts`), registration unchanged (`base-server-mcp-registration.test.ts`). |

**Scenario 4 criterion corrected**: the plan said "no `lastUpdatedAt` bumped" on self rows. On staging, the pre-existing `HealthUpdater` rewrites every tool (`updateHealth` → `updateTool`) at startup and every `HEALTH_UPDATE_INTERVAL_MS` (default 300000), so all 626 rows' `lastUpdatedAt` changes regardless. `importedAt`, written only on import, is the correct signal and was used instead.

### 3.1 Defect found and fixed: api-gateway emitted no lifecycle events

- **Observed**: after the first deploy, `bit_registry` had 17 docs for 18 non-orchestrator Bits; api-gateway logged `mcp_server.registration.published` but no `bit_lifecycle.*`.
- **Cause**: `ApiGatewayServer.start()` overrides `Bit.start()` with its own listener and never calls `super.start()`, so the `started` publication (and therefore `stopped`) never ran.
- **Fix** (`59d71221`): the started publication is extracted to a protected, idempotent `publishLifecycleStarted()`, which api-gateway calls after `publishRegistration()`. A source-guard test fails if any `src/apps` Bit overrides `start()` without `super.start()` or `publishLifecycleStarted()`; it fails on the pre-fix code (flags `api-gateway.ts` only) and passes after. Other overrides (tool-gateway, llm-bot, context-pack, stream-analyst) already delegate to `super.start()`.
- **Staging re-verification** (second `bit deploy --all --loki --context staging`, 14:57–15:01Z, 19 succeeded): api-gateway logged `mcp_server.registration.published` then `bit_lifecycle.event_published started`. `bit_registry` now holds 18 docs (all non-orchestrator Bits), all active.
- **Mass-restart result (bonus scenario)**: every Bit's old container published `stopped` and each new one `started`. The new orchestrator processed 18 `started` (17 `restart_detected` + api-gateway first sighting with `server_record_current`) and 3 `stopped` that were published while the orchestrator itself was being replaced (retained by JetStream, delivered in order). Each restarted Bit's full tool set was deprecated, then reactivated (for example utility 25/25, scheduler 16/16). End state: 626/626 tools active, per-origin counts identical to baseline, self rows 367 with no new imports, 0 handler errors.

### 3.2 Registration subscription now acks (BL-013, REQ-009)

- **Root cause**: `Bit.onMessage` defaults to `ack: 'explicit'` and the NATS driver auto-acks only in `'auto'` mode. The Sprint 65 tool-orchestrator handler never called `ctx.ack()`; `onMessage` acks only on handler errors and dedupe drops. JetStream redelivered every registration after 60 s, and the in-process dedupe (10 min TTL) dropped and acked the redelivery. That hid the problem until an orchestrator restart inside the window re-stored the registration.
- **Scan**: 26 `onMessage` subscriptions in `src/apps`/`src/common`. Only 2 never acked, both on this topic: tool-orchestrator (active) and tool-gateway (inactive). Both are fixed; a source guard now covers all subscriptions.
- **Staging** (deploy 3, 15:29–15:34Z): consumer `staging-internal-mcp-registration-v1-tool-orchestrator-durable` showed ack floor = last delivered (ack ~10 µs after delivery), 0 outstanding acks, 0 redelivered. Lifetime deliveries were 1,204 vs 412 for context-pack's always-acking consumer on the same subject (historical redeliveries). Ack-window test: utility registration at 15:34:53.9Z, orchestrator restarted 15:35:09Z. At 15:36:25Z the new process had received nothing for utility and logged 0 dedupe drops; the utility record was last written by the lifecycle path at 15:34:53.97Z.

### 3.3 Defect found and fixed: concurrent started/stopped race (BL-006)

- **Observed** (deploy 3): query-analyzer was running, but `bit_registry` said `stopped` (with the new instance id), its 14 tools were `deprecated`, and its server record was `inactive`, so RegistryWatcher kept it disconnected.
- **Cause**: `started` (new instance) and `stopped` (old instance) were both queued in JetStream while tool-orchestrator was being replaced. They were delivered 1.5 ms apart on separate subscriptions and handled concurrently. Both read `bit_registry` before either wrote, so the stale-stop check compared against the old instance and passed (15:34:06.066 `started_received` → .067 `stopped_received` → .073 `restart_detected` → .101 `tools_deprecated` → .119 `bit_stopped`). The second deploy's mass restart had avoided this only by timing.
- **Fix** (`82b8cba1`): `BitLifecycleCoordinator` serializes handling per Bit (`runExclusive(bitName)`); different Bits stay concurrent, a failed handler does not block later events, and idle queues are removed. Three tests reproduce both delivery orders and failure isolation; all fail on the previous code and pass after.
- **Staging re-verification** (deploy 4, `--all --loki`, 15:39–15:44Z, 19 succeeded): the mass restart reproduced the interleaving. For utility, `started_received` (new) came at 15:43:50.696 and `stopped_received` (old) at 15:43:51.946, while the start was still running. The stop waited for `restart_detected` (15:43:53.158), then logged `stale_stop_ignored` (15:43:54.789). The previous code would have deprecated utility. query-analyzer's leftover stopped state healed (its stop was ignored as a duplicate, then `restart_detected` and tools reactivated). Totals: 18 `restart_detected`, 5 `stopped_received` (3 applied, 1 stale, 1 duplicate), 0 handler errors. End state: 626/626 tools active, 18/18 Bits active, per-origin counts unchanged, 367 self rows with no new imports; the registration consumer has 0 outstanding and 0 redelivered.

### 3.4 llm-bot outage found by the human and fixed (BL-014, REQ-010)

- **Reported**: no llm-bot reply on staging (trace `66f16f5e-7ca4-4412-af30-3c2404080861`). `fleet_trace`: query-analyzer OK → llm-bot `llm_bot.processor.error` (`Invalid 'tools[233].name': string too long ... 129`, max 128) → `routing.next.fallback_egress` → ingress-egress `integration-bit.egress-missing-text` (Twitch; nothing sent).
- **Not caused by Sprint 70**: Loki shows the last llm-bot success at 2026-11-30T02:51:10Z and the first failure at 03:17Z, during the Sprint 68 namespacing deploys and about 11 h before the first Sprint 70 staging deploy. All 6 llm-bot requests since then failed. llm-bot received no traffic during BL-010, so this report's earlier scenarios never exercised a chat reply (OBS-009).
- **Cause**: tool-orchestrator caps exposed names at 128 (`namespaces.join('.') + canonicalName`), then `McpBridge` adds `mcp:` and llm-bot's `ToolRegistry` sanitizes to `mcp_` with no bound, so 125–128 becomes 129–132. All 9 over-length names (of 659 tools sent) came from the 367 self-import rows. Also found: tool-orchestrator served every registry row regardless of `status` (OBS-010).
- **Fix**: `20867e81` bounds names at 128 in llm-bot (cut + 8 hex of sha256(id)). `a6046333` hid every non-active tool from MCP clients; deploy 5 showed this left llm-bot with 74 of 278 tools because it connected mid-deploy while other Bits' tools were lifecycle-deprecated, and llm-bot lists tools only on connect. `47c411ca` keeps serving `deprecatedBy = bit.stopped` tools and hides `disabled` and other deprecations. Tests: 7 (llm-bot names; 3 fail on the old code) and 4 (exposure by status; 3 fail on both the no-filter and the active-only versions).
- **Staging data** (approved, about 20:27Z): one checked transaction copied the 367 rows with `sourceMetadata.mcpServer.name = tool-orchestrator` to `platform_tool_registry_backup_s70_bl014` and set them `deprecated` (`lifecycle.deprecatedBy = cleanup.self-import`). No other rows changed: 259 active + 367 deprecated. The rows stayed deprecated through deploys 5 and 6 (re-discovery merges other fields, HealthUpdater merges `health`, reactivation needs `bit.stopped`). On 2026-12-02 at 02:07Z they were deleted (REQ-011, approved; one checked transaction, exactly 367 rows); the backup table is kept.
- **Deploy 5** (`--all --loki`, 19 succeeded): llm-bot connected at 20:33:07 while only 45 tools were active and kept 74 tools. A live `@BitBrat` message still got a reply (78 tools sent, `basic_get_current_time` called). After a manual llm-bot restart: 278 tools sent, longest name 76, reply OK.
- **Deploy 6** (`--all --loki`, 19 succeeded, with `47c411ca`): llm-bot connected mid-deploy at 20:43:07 and received all 288 tools, no manual restart. Live message `d69f0e5c3664b62bce85344c5a1632e5`: 292 tools sent, longest name 76, none over 128, no self-import tools; reply "Post-deploy check: it's 8:43 PM UTC on December 1, 2026. Fun Twitch fact: …", delivered (`egress.forwarded` 1/0). Lifecycle in the new orchestrator: 18 `restart_detected`, 15 `stopped_received` (5 stale), 0 handler errors; 18/18 Bits active.
- **Note**: a message without `@BitBrat` is routed to `internal.router.dlq.v1` (rule `contextualization-reaction-bot` needs the mention, a Slack mention or a DM). This is routing configuration, not a fault.

## 4. Deviations From the Execution Plan

| Plan | Actual | Approval |
|---|---|---|
| Agent-dev E2E | Staging E2E | REQ-005 |
| Deploy 4 services with `bit deploy <svc> --no-deps` | `bit deploy --all --loki --context staging` (single-service remote deploys are broken in brat, §5) | REQ-008 (human-directed) |
| Flags per test Bit (utility, reflex, scheduler) | `ENABLE_BIT_LIFECYCLE_EVENTS` in `env/staging/global.yaml` (docker contexts pool all overlays into one `.env.brat`, so per-service files are effectively global) | REQ-007 ("update the staging configs as needed") |
| Scenario 6 on staging, then restore flags | Waived; staging left with flags ON | REQ-007 |
| Scenario 4: no `lastUpdatedAt` bump | `importedAt` used (HealthUpdater rewrites all rows) | Recorded here |
| D1–D8, BL-002 env overlays, BL-007 `mcpAuth` | As recorded in `README.md` and backlog history | REQ-004/005 |
| (not planned) | Amendment A1: ack the registration subscription (BL-013) | REQ-009 |

## 5. Findings Not Fixed (pre-existing; follow-ups)

| Finding | Impact | Evidence |
|---|---|---|
| `bit deploy <service>` cannot target remote (ssh) docker hosts: the temp compose file is neither synced nor path-mapped, contains no `bitbrat-base` for the base build, and keeps `build.context: ../..` relative to the repo root | Single-service staging deploys fail; only `--all` works | REQ-008; `docker-compose-strategy.ts` single-service path vs bulk scp of `.docker-compose.merged.yaml` |
| `bit deploy --dry-run` still rsyncs hooks and scp's secure files to remote hosts | Not a safe preview | REQ-006 |
| Bits do not exit on SIGTERM: the signal handler calls `close()` but neither closes the HTTP server nor exits | Every `docker stop`/`restart` waits 10 s and SIGKILLs (scheduler exit 137). Lifecycle is unaffected (`stopped` is published within ~30 ms) | Staging scenario 3 |
| MCP resource discovery fails for scheduler and event-router (`discovery_error`, `type: resources`, empty error) | Tools unaffected; resources from those servers not listed | Staging orchestrator logs |
| Restart reactivation restores all lifecycle-deprecated tools, including ones a new Bit version may have removed | Possible stale tools after an upgrade that removes tools | Known limitation (BL-006) |
| A stale `tool-gateway` server record remains on staging (the 367 self-imported rows were deprecated in BL-014 and deleted in REQ-011) | RegistryWatcher retries `tool-gateway` and `obs-mcp` | Baseline; backup of the deleted rows: `platform_tool_registry_backup_s70_bl014` |
| llm-bot failures are silent: the empty reply reaches egress and is dropped (`integration-bit.egress-missing-text`) | The user sees nothing on any llm-bot error | REQ-010 trace |
| tool-orchestrator never sends `tools/list_changed`; llm-bot lists tools only on connect | A client keeps the list it saw at connect; stopped Bits' tools must stay served | BL-014 deploy 5 (74 of 278 tools) |
| context-pack container reports `unhealthy`: its health-check URL returns 404 | Health status only; the context-pack step runs | `docker inspect` health log |
| `agent-dev-e2e.test.ts` provisions real contexts during `npx jest` | Repo residue after full test runs | REQ-005 |
| `bid_results` scope filters match nothing | Pre-existing persistence bug | BL-012 investigation |

## 6. Staging End State

- Sprint branch code on all 19 Bits; `ENABLE_BIT_LIFECYCLE_EVENTS=true` and `ENABLE_LIFECYCLE_TOOL_DISCOVERY=true` (human: no rollback, REQ-007).
- Migrations 033 and 034 applied. `bit_registry` populated (18/18 active).
- Deployed at `47c411ca` (deploy 6). `platform_tool_registry`: 259 rows, all active; the 367 self-import rows were deleted on 2026-12-02 (REQ-011; backup table `platform_tool_registry_backup_s70_bl014` kept). llm-bot receives 288 tools from tool-orchestrator and replies to `@BitBrat` messages.
- The flag overlays (`env/staging/global.yaml` lifecycle block, `env/staging/tool-orchestrator.yaml`) were copied to the main checkout's git-excluded `env/staging/` on 2026-12-02 (REQ-012), so deploys from `main` keep both flags on.
