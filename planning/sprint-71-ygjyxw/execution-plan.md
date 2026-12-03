# Execution Plan – sprint-71-ygjyxw

**Sprint**: Sprint 71: Tool Lifecycle Reliability - Heartbeat & Graceful Degradation
**Role**: Lead Implementor
**Source documents**: `planning/sprint-69-jgzfwu/technical-architecture.md` (TA), `planning/sprint-69-jgzfwu/implementation-plan.md` (IP, "Sprint 71" section), `planning/sprint-70-5nkkqh/` (README, verification report, retro FOLLOW-004, key learnings LEARN-001…010)
**Backlog**: `planning/sprint-71-ygjyxw/backlog.yaml` (BL-001 … BL-017)
**Estimated effort**: 40–65 h. The IP estimate is 24–40 h. The difference comes from the code-reality corrections in §3, the status-gate cache invalidation, the metrics aggregation redesign (D8), and a staging E2E sized from Sprint 70's actual cost. Leaving out the two P2 items (BL-012, BL-013) saves 3–5 h.
**Status**: **Approved** (REQ-003, 2026-12-02). Approval covers D1–D10, the P2 items BL-012/BL-013 (kept in scope), the PR policy in §10, and staging as the E2E target (deploy plan re-confirmed before BL-016).

---

## 1. Objective

Sprint 70 made tool availability follow *graceful* Bit lifecycle events (`started`/`stopped`). Sprint 71 extends it to *ungraceful* failures and to execution:

1. Bits publish a periodic `internal.bit.heartbeat.v1`.
2. tool-orchestrator detects Bits that went silent (crash, SIGKILL, partition). It marks their tools `degraded` and restores them when the Bit returns.
3. Every tool execution checks the tool's status. It fails fast with an LLM-readable message when a tool cannot work, instead of retrying a dead connection.
4. Every tool state transition publishes a `internal.tool.{registered,updated,deprecated,removed}.v1` event.
5. Every execution is recorded, and per-tool error rates (current and historic), latency percentiles and error breakdowns are aggregated for future LLM-driven tool selection.

Every part sits behind a feature flag and is validated end to end on staging.

## 2. Current Code Baseline (verified 2026-12-02, branch base `53b1966d`)

| Area | Current state | Evidence |
|------|---------------|----------|
| Heartbeat contract | `INTERNAL_BIT_HEARTBEAT_V1` and `BitHeartbeatEventV1` (`metadata{uptime, health, toolCount}`) are defined and accepted by `isBitLifecycleEventV1`, but nothing emits or consumes them. The JSON schema already allows `heartbeat`. The topic is **not** in `architecture.yaml`. | `src/types/events.ts:390, 465-497`; `architecture.yaml:462-473` |
| Lifecycle publishing | `publishBitLifecycleEvent(eventType: 'started'\|'stopped')` uses `createMessagePublisher(busPrefix+topic).publishJson`, is fail-open, and is bounded by `BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS` (3000). `publishLifecycleStarted()` is protected and idempotent; api-gateway calls it directly because it overrides `start()`. | `src/common/base-server.ts:305-337, 2040-2126`; `api-gateway.ts:293` |
| Bit `close()` order | stopped → clear debug-cache interval → shutdown hooks → unsubscribers → resources (reverse) → tracing. The only Bit timer is the 60 s debug-cache cleanup. | `base-server.ts:343-395, 230-232` |
| Bit health | `readinessCheck?: () => boolean \| Promise<boolean>` drives `/readyz`. No `degraded` concept. | `base-server.ts:77-78, 907-925` |
| Lifecycle coordinator | `BitLifecycleCoordinator.handleStarted/handleStopped`, serialized per Bit with `runExclusive(bitName)` (per process). Deprecates via `store.batch` merge `{status:'deprecated', lifecycle:{deprecatedBy:'bit.stopped',…}}`. Reactivates only `deprecatedBy='bit.stopped'` tools. Shallow merge replaces the whole `lifecycle` object. | `modules/lifecycle/bit-lifecycle-coordinator.ts:87-394` |
| `bit_registry` | `status: 'active'\|'stopped'`. Has `instanceId`, `previousInstanceId`, `startedAt`, `restartCount`, `lastEventAt`. **No heartbeat fields.** Generic JSONB table (migration 034). | coordinator `:40-59`; `migrations/034-create-bit-registry.sql` |
| Tool status | `ToolStatus = 'active' \| 'deprecated' \| 'disabled'`. **No `degraded`, `inactive` or `removed`.** No `statusReason` or `lastSeenAt`. `ToolLifecycleInfo.deprecatedBy: 'bit.stopped' \| 'cleanup.self-import'`. A zod copy of the enum lives in `tool.list`. | `modules/types/tool-registry-document.ts:9-27, 91-111`; service `:724` |
| HealthUpdater | Every `HEALTH_UPDATE_INTERVAL_MS` (300000) it queries Loki per tool and rewrites `health{status,…}`, `lastHealthCheckAt` and `lastUpdatedAt` on every row. Zero invocations yields `unhealthy`. It **never touches `status`**. | `observer/health-updater.ts`; `tool-registry.ts:276-293, 355-396` |
| Served tools | `servableTools()` serves `active`, plus `deprecated` tools with `deprecatedBy='bit.stopped'` (BL-014: llm-bot lists tools only on connect). | `tool-orchestrator-service.ts:1410-1415` (used at 1477, 1892, 1912, 1919) |
| Execution choke point | Every path (SSE MCP, namespace endpoints, REST `POST /v1/tools/:tool`, compositions) ends in `ToolGateway.execute`: cached lookup → model → RBAC → source switch. **No status check.** The tool LRU cache has a 5-minute TTL. `executeMcp` retries 3× with 1 s backoff and throws on `isError` results. | `modules/gateway/tool-gateway.ts:192-336, 445-456, 770-830` |
| Execution telemetry | `logToolInvocationEvent` writes `tool.invocation` JSON (status `success\|error\|denied`, `durationMs`) to stdout for Loki. **Nothing persists per-execution metrics.** `tool_execution_metrics` does not exist. | `tool-gateway.ts:1211-1293` |
| Tool events | **Nothing** defines or publishes `internal.tool.*` events or a `ToolEventPublisher`. Candidate emit points: the registry adapter `registerTool` (new row), the coordinator, `ToolRegistry.deleteTool` (admin `:2368`, dedupe `tool-registry.ts:334/344/583`). On re-discovery of an existing tool the adapter only bumps `lastUpdatedAt`, so schema changes are never persisted. | `tool-orchestrator-service.ts:2574-2661`; `tool-registry.ts:298` |
| DocumentStore | Supports `<`/`<=`/`>`/`>=` on nested paths. ISO strings are compared as `::timestamp`. Supports `orderBy`, `limit`, `offset`, and transactional `batch()` with `set`/`delete` and shallow merge. **No count or aggregate API.** One generic table per collection; **a new collection needs a migration.** Latest migration: `034`. | `src/common/persistence/postgres-store.ts:28-53, 425-467, 520-603`; `interfaces.ts:20-25, 112-118` |
| Test fixture | `lifecycle/__fixtures__/fake-document-store.ts` supports only `==` and `array-overlap`, and ignores `orderBy`/`limit`. | fixture |
| Orchestrator timers | The 60 s `setInterval(loadToolsFromRegistry)` is neither stored nor cleared in `close()`. | service `:351-359, 399-431` |
| Flags | Manifest-based (`features.enabled`). `bit.lifecycle.events.enabled` and `tool.lifecycle.discovery.enabled` are both default false, delivered via env overlays. Listing a key under `env:` in `architecture.yaml` makes it required. Staging has both ON (Sprint 70 REQ-007/REQ-012). | `feature-flags.manifest.json:37-48`; `architecture.yaml:1101-1103` |
| Build/tests | `npx tsc --noEmit` clean. Orchestrator, lifecycle, persistence and guard suites: 29 passed, 3 skipped; 414 tests passed, 30 skipped, 0 failed. | REQ-002 baseline run |

## 3. Design Decisions Requiring Approval (deviations from TA/IP)

The TA was written against an assumed schema, and the TA and IP disagree in three places. These decisions adapt the plan to the real code and resolve the conflicts. **Approving this plan approves D1–D10.**

| ID | Decision | Why | TA/IP reference |
|----|----------|-----|-----------------|
| D1 | **Status model**: add `degraded` to the top-level `ToolStatus`. The TA's `inactive` maps to the existing `disabled`, which has the same meaning (admin turned it off). The TA's `removed` is the row being deleted, not a stored status. Add `lifecycle.degradedBy: 'heartbeat.timeout'`, `degradedAt`, `degradedReason`. `servableTools()` keeps serving `degraded` tools. | `data.status` doesn't exist (Sprint 70 D1). A separate `removed` status would add rows nothing reads. `health.status` can't carry degradation because the HealthUpdater overwrites it every 5 minutes from Loki. Degraded tools must stay served, for the same llm-bot list-on-connect reason as BL-014. | TA §3.3, §8.1, App. A.1 |
| D2 | **Liveness is tracked per Bit, not per tool.** A heartbeat writes one merge into `bit_registry/<bit>`: `lastHeartbeatAt`, `heartbeatIntervalMs`, `health`, `uptimeMs`, `toolCount`. The monitor queries `bit_registry`. A tool's "last seen" is its Bit's `lastHeartbeatAt`. Tools get no `lastSeenAt` field. | The TA rewrites `lastSeenAt` on every tool of the Bit on every heartbeat. On staging that is about 260 row writes per 30 s, on top of the HealthUpdater's full rewrite. Per Bit it is 18 writes per 30 s and one indexed query per check. | TA §6.1 `handleBitHeartbeat`, §6.2; IP Tasks 3–4 |
| D3 | **Heartbeat emission**: start the timer inside `publishLifecycleStarted()`, so api-gateway's `start()` override gets it too (LEARN-001). Gate it with the existing `ENABLE_BIT_LIFECYCLE_EVENTS`. Interval is `BIT_HEARTBEAT_INTERVAL_MS` (default 30000; `0` disables). The timer is `unref()`'d and cleared **as the first step of `close()`, before `stopped` is published**. Payload: the full lifecycle base fields plus `metadata{uptime, health, toolCount}`. `health` is `healthy` if `readinessCheck` passes or is absent, `degraded` if it returns false, and `unhealthy` if it throws. `heartbeatIntervalMs` is added to `started` and `heartbeat` (additive). | Clearing before `stopped` guarantees no heartbeat follows a `stopped` from the same instance. Advertising the interval lets the orchestrator size per-Bit timeouts, and skip Bits that run pre-Sprint-71 code instead of falsely degrading them. | TA §4.1–4.2; IP Task 2 |
| D4 | **Monitor**: gated by a new flag (`ENABLE_TOOL_HEARTBEAT_MONITOR`). Every `HEARTBEAT_CHECK_INTERVAL_MS` (60000) it selects `bit_registry` docs with `status='active'` that advertise `heartbeatIntervalMs`. A Bit is stale when `now − lastHeartbeatAt > max(BIT_HEARTBEAT_TIMEOUT_MS (90000), 3 × heartbeatIntervalMs)`. A stale Bit becomes `degraded`, and so do its `active` tools (never `deprecated` or `disabled` ones), inside `runExclusive(bitName)` (LEARN-007). There is a **startup grace**: no evaluation until one full timeout after the orchestrator starts. Runs never overlap, and the interval is stored and cleared in `close()`. The heartbeat *handler* runs under the existing discovery flag, so liveness is always recorded. | Prevents mass degradation after the orchestrator itself was down, and false positives from custom intervals. Separating the handler flag from the monitor flag lets staging collect heartbeat data before anything is degraded. | TA §6.2; IP Task 4, risks 1–2 |
| D5 | **Recovery**: a heartbeat from the current instance of a `degraded` Bit sets the Bit to `active`. It also restores tools with `degradedBy='heartbeat.timeout'`, and only those. A `started` from a new instance (restart) restores them too, alongside Sprint 70's `bit.stopped` reactivation. Heartbeats are **ignored** in four cases: from tool-orchestrator itself, from an instance other than the registered one, from an instance already recorded as `stopped`, and when older than the last recorded heartbeat. | Restores exactly what the monitor degraded, the same way Sprint 70 restores exactly what `bit.stopped` deprecated. Heartbeats that arrive out of order or late after shutdown are expected with at-least-once delivery. | TA §6.1, §8.3 |
| D6 | **Execution status gate** in `ToolGateway.execute`, after RBAC and before routing. It is the single choke point for every path. Gated by a new flag (`ENABLE_TOOL_STATUS_ENFORCEMENT`). Policy: `active` executes; `degraded` executes and logs `warn`; `deprecated` with `bit.stopped` **fails fast** ("temporarily unavailable: source service `<bit>` is stopped"); any other `deprecated` fails ("deprecated: `<reason>`"); `disabled` fails ("disabled"); a missing tool keeps the existing not-found error. Failures throw a typed `ToolUnavailableError` (`code`, `toolStatus`, `reason`) and **make no MCP call**. Tool results are **never rewritten**. Each coordinator and monitor transition invalidates the affected tool IDs in the gateway's 5-minute tool cache. | Resolves a TA/IP conflict: the TA executes deprecated tools with a warning, the IP rejects them. A stopped Bit's MCP client is disconnected, so attempting the call costs 3 retries plus a timeout and always fails. The TA's warning prefix would corrupt structured (JSON) tool output. Without invalidation, status changes would lag by up to 5 minutes. | TA §8.2, §10.4; IP Task 6 |
| D7 | **Tool lifecycle events**: four topics, `internal.tool.{registered,updated,deprecated,removed}.v1`. Plain JSON, the Sprint 70 lifecycle convention. Published by a `ToolEventPublisher` in tool-orchestrator **after** the store write succeeds, fail-open. Gated by a new flag (`ENABLE_TOOL_LIFECYCLE_EVENTS`). Payloads follow TA §3.3 with these changes: the origin comes from `sourceMetadata.mcpServer.name`, plus additive `eventId`, `correlationId` and `trigger`. **Emission map**: `registered` when the adapter creates a new row; `updated` on every status transition (`active→degraded`, `degraded→active`, `deprecated→active`); `deprecated` on `bit.stopped`; `removed` on `ToolRegistry.deleteTool`. **A heartbeat timeout publishes `tool.updated.v1`, not `tool.deprecated.v1`.** | Resolves the TA §5.1 vs IP Task 9 conflict: the event name should match the status. Schema-change detection is impossible today because re-discovery doesn't persist schema changes, so it is out of scope (§4). | TA §3.3, §5; IP Tasks 5, 9 |
| D8 | **Metrics**: migration `035` creates `tool_execution_metrics` (raw) and `tool_metrics_aggregates`, as generic JSONB tables with indexes on `(toolId, timestamp)`. Every `execute` outcome is recorded in `finally`, **fire-and-forget**. Fields follow TA A.3.1, plus `outcome: success\|error\|denied\|unavailable`. `errorRate = (error + unavailable) / (success + error + unavailable)`; `denied` is counted but excluded. **Aggregates are not recomputed on every execution.** A dirty-set aggregator recomputes a tool at most once per `TOOL_METRICS_AGGREGATE_INTERVAL_MS` (60000). The current window is 1 h. Historic data is 7 UTC daily buckets. Percentiles use nearest rank. Raw rows are pruned daily after `TOOL_METRICS_RETENTION_DAYS` (30). Tool args and results are not stored, and `errorMessage` is truncated to 500 characters. Gated by a new flag (`ENABLE_TOOL_EXECUTION_METRICS`). | The IP re-queries 1 h and 7 d of raw rows after every call, which costs O(n) per execution. DocumentStore has no aggregate API, so aggregation runs in memory over bounded queries. RBAC denials say nothing about tool reliability. Leaving out args and results avoids persisting user data. The Loki-based HealthUpdater stays unchanged. | TA §9.3, App. A.3; IP Tasks 7–8 |
| D9 | **Read surface**: a platform-only `tool.metrics` admin tool (read scope) on tool-orchestrator. It returns the aggregate for a `toolId`, or the top N tools by `errorRate` or `p95LatencyMs` with a minimum sample size. *(P2)* | Makes the acceptance criteria observable without psql, and is the "how to query metrics" surface IP Task 10 asks to document. | IP Task 10 |
| D10 | **Flags and config**: four new manifest flags, all default `false`: `tool.heartbeat.monitor.enabled`, `tool.status.enforcement.enabled`, `tool.lifecycle.events.enabled`, `tool.execution.metrics.enabled`. They are delivered through env overlays, as in Sprint 70. Numeric settings (`BIT_HEARTBEAT_INTERVAL_MS`, `BIT_HEARTBEAT_TIMEOUT_MS`, `HEARTBEAT_CHECK_INTERVAL_MS`, `TOOL_METRICS_*`) are optional, have code defaults, and are documented. **None** of them is listed under `env:` in `architecture.yaml`. | Each subsystem can be enabled or rolled back on its own on shared staging. Listed keys are required, and services exit when one is missing (Sprint 70 BL-002). | TA App. B; IP Rollout Phase 2 |

**Heartbeat-driven self-healing** *(P2, BL-013)*: today a lost `started` event (publish timeout, fail-open) leaves the Bit unregistered until its next restart. With BL-013, a heartbeat from an unknown instance **newer** than the registered one, judged by an additive `instanceStartedAt`, is promoted to the `started` path, which runs discovery and reactivation. A heartbeat from an older instance is ignored. This is optional and can be deferred without affecting the rest of the sprint.

## 4. Scope

### In scope
- Heartbeat publishing in the Bit base class, plus the `heartbeatIntervalMs` field on `started`
- tool-orchestrator: heartbeat handler, liveness fields on `bit_registry`, heartbeat-timeout monitor, degradation and recovery
- The `degraded` tool status and its lifecycle markers; serving degraded tools
- Status enforcement at execution, with graceful typed errors and tool-cache invalidation on transitions
- `ToolEventPublisher` and the four `internal.tool.*.v1` topics, emitted at every transition in the D7 map
- `ToolMetricsTracker`: per-execution recording, error categorization, aggregation, retention pruning, migration 035
- `tool.metrics` read tool (P2) and heartbeat self-healing (P2)
- Topic registry entries (`architecture.yaml`), JSON schemas, the topic catalog, four new feature flags
- Unit tests, `validate_deliverable.sh`, staging E2E, guide documentation, closeout artifacts

### Out of scope
- Schema or description change detection on re-discovery, and `tool.updated.v1` for schema changes. Re-discovery doesn't persist changes today. This ties to Sprint 70 FOLLOW-004, "reactivate on re-import instead of on restart".
- Automatic removal of tools whose Bit hasn't been seen for over 7 days (TA §5.1 "decommissioned"). This is a retention policy decision for the human.
- Changing the HealthUpdater to use `tool_metrics_aggregates` instead of Loki (follow-up)
- llm-bot consuming tool events or `tools/list_changed` (Sprint 70 FOLLOW-010)
- External MCP import (Sprint 72)
- `DEPRECATE_MCP_REGISTRATION_V1` and removing the old registration path (Phase 3)
- Sprint 70 tooling follow-ups: single-service remote deploy, `--dry-run` side effects, SIGTERM exit, agent-dev e2e residue
- Staging data cleanup: the stale `tool-gateway` service record and the backup table drop

## 5. Deliverables → Backlog Map

| # | Deliverable | Key files | Backlog |
|---|-------------|-----------|---------|
| 0 | Staging read-only baseline and worktree overlay copy | `request-log.md`, worktree `env/staging/` (git-excluded) | BL-001 |
| 1 | Event contracts: heartbeat fields, tool event types, constants, guards, schemas, topics | `src/types/events.ts`, `documentation/schemas/*.json`, `architecture.yaml`, `documentation/reference/topic-catalog.md` | BL-002 |
| 2 | Feature flags and config defaults | `src/common/feature-flags.manifest.json`, `src/common/feature-flags.ts`, `env/local/global.yaml` | BL-003 |
| 3 | Tool status model and execution policy | `modules/types/tool-registry-document.ts`, new `modules/lifecycle/tool-status-policy.ts`, `servableTools()`, `tool.list` zod | BL-004 |
| 4 | Bit heartbeat publishing | `src/common/base-server.ts`, `src/common/__tests__/base-server-heartbeat.test.ts` | BL-005 |
| 5 | Heartbeat handler and recovery | `bit-lifecycle-coordinator.ts`, `tool-orchestrator-service.ts`, tests | BL-006 |
| 6 | Heartbeat timeout monitor | new `modules/lifecycle/heartbeat-monitor.ts`, service wiring, extended fake store, tests | BL-007 |
| 7 | Execution status gate and cache invalidation | `modules/gateway/tool-gateway.ts`, new `tool-unavailable-error.ts`, tests | BL-008 |
| 8 | Tool lifecycle events | new `modules/registry/tool-event-publisher.ts`, adapter, coordinator, monitor, `tool-registry.ts`, tests | BL-009 |
| 9 | Metrics tracker, aggregator, retention, migration | new `modules/metrics/tool-metrics-tracker.ts`, `error-categorizer.ts`, `migrations/035-create-tool-execution-metrics.sql`, tests | BL-010 |
| 10 | Metrics recording in execute | `tool-gateway.ts`, tests | BL-011 |
| 11 | `tool.metrics` read tool (P2) | `tool-orchestrator-service.ts`, tests | BL-012 |
| 12 | Heartbeat self-healing (P2) | coordinator, `events.ts`, tests | BL-013 |
| 13 | Documentation | `documentation/guides/tool-orchestrator.md`, `planning/sprint-71-ygjyxw/README.md` | BL-014 |
| 14 | Validation script | `planning/sprint-71-ygjyxw/validate_deliverable.sh` | BL-015 |
| 15 | Staging E2E evidence | `planning/sprint-71-ygjyxw/verification-report.md` | BL-016 |
| 16 | Closeout and handoff | `verification-report.md`, `retro.md`, `key-learnings.md`, `publication.yaml`, manifest | BL-017 |
| 17 | Amendment (REQ-018): heartbeat message expiry via JetStream per-message TTL | `src/services/message-bus/{index,nats-driver}.ts`, `src/common/base-server.ts`, tests, docs | BL-018 |
| 18 | Amendment (REQ-020): 7-day `max_age` on the JetStream stream | `src/services/message-bus/nats-driver.ts`, tests, docs | BL-019 |
| 19 | Amendment (REQ-025): tool-orchestrator MCP tools receive their arguments | `src/apps/tool-orchestrator-service.ts`, tests | BL-020 |
| 20 | Amendment (REQ-027): the LLM sees each tool's parameters | tool-orchestrator and/or llm-bot schema path, tests | BL-021 |

## 6. Execution Order

WIP limit 1. Items run in backlog order, and dependencies are enforced.

```
BL-001 baseline ──────────────────────────────────────────────────────────────┐
BL-002 contracts ─┬─> BL-005 Bit heartbeat                                     │
BL-003 flags ─────┤                                                            │
BL-004 status ────┴─> BL-006 handler ─> BL-007 monitor ─┬─> BL-009 tool events │
                  └─> BL-008 status gate ───────────────┤                      │
                      BL-010 metrics tracker ─> BL-011 metrics in execute ─> BL-012 (P2)
                      BL-006 ─> BL-013 self-healing (P2)                       │
                                    all impl ─> BL-014 docs ─> BL-015 validate ─> BL-016 staging E2E ─> BL-017 closeout
```

**Working order**: BL-001 → BL-002 → BL-003 → BL-004 → BL-005 → BL-006 → BL-007 → BL-008 → BL-009 → BL-010 → BL-011 → BL-012 → BL-013 → BL-014 → BL-015 → BL-016 → BL-017.

**Amendment (REQ-018, 2026-12-03)**: BL-018 (heartbeat message expiry) is added after BL-017 in the backlog and runs before BL-016, which now depends on it.

**Amendment (REQ-020, 2026-12-03)**: BL-019 (7-day stream retention) is added after BL-018 and runs before BL-016, which now depends on it.

**Amendment (REQ-025, 2026-12-03)**: BL-020 (MCP arguments for tool-orchestrator tools), found during BL-016, is added after BL-019. BL-016 is re-verified after it.

**Amendment (REQ-027, 2026-12-03)**: BL-021 (tool parameters for the LLM), found while verifying BL-020, is added after BL-020. BL-016 is re-verified after it.

**Planned commits** (one coherent unit each, AGENTS.md §2.5.1): BL-002+BL-003 → BL-004 → BL-005 → BL-006 → BL-007 → BL-008 → BL-009 → BL-010 → BL-011 → BL-012 → BL-013 → BL-014+BL-015 → BL-016 evidence → BL-017. BL-001 produces no code (request-log evidence only).

## 7. Acceptance Criteria (sprint level)

1. With `ENABLE_BIT_LIFECYCLE_EVENTS=true`, every Bit that published `started` (including api-gateway) publishes `internal.bit.heartbeat.v1` every `BIT_HEARTBEAT_INTERVAL_MS` (default 30 s). Heartbeats stop before `stopped` is published, and none follows it. `BIT_HEARTBEAT_INTERVAL_MS=0` disables them. A publish failure never throws out of the timer.
2. With the discovery flag on, each heartbeat updates `bit_registry/<bit>.lastHeartbeatAt` with one write. Heartbeats are ignored when they come from tool-orchestrator itself, from a stale or stopped instance, or arrive out of order. p95 handler time on staging is under 100 ms (from handler duration logs).
3. With the monitor flag on, a Bit that stops heartbeating without `stopped` (SIGKILL) is `degraded` in `bit_registry` within `timeout + check interval`. So are all of its previously `active` tools, with `lifecycle.degradedBy='heartbeat.timeout'`. Other Bits are unaffected. No Bit is degraded during the startup grace. Over a 10-minute healthy window on staging, zero Bits are degraded (no false positives).
4. When the degraded Bit heartbeats again from the same instance, or restarts, exactly the heartbeat-degraded tools return to `active`. Manually deprecated and `disabled` tools never change.
5. With the enforcement flag on, `ToolGateway.execute` applies the D6 policy for every status. Fail-fast outcomes make no MCP call and return in under 100 ms. Transitions take effect on the next call without waiting for the cache TTL. With the flag off, execution is unchanged.
6. MCP clients (llm-bot) keep receiving `degraded` tools, and the BL-014 serving rules are otherwise unchanged. A staging chat round trip (`@BitBrat`) gets a reply.
7. With the tool-events flag on, each transition in the D7 map publishes exactly one event per affected tool, after the write. Payloads validate against the JSON schema, and a publish failure doesn't fail the transition.
8. With the metrics flag on, every `execute` outcome (success, error, denied, unavailable) writes one `tool_execution_metrics` row without delaying the result. For 50 executions (40 success, 10 failure), `tool_metrics_aggregates` shows `errorRate 0.2`, the correct daily bucket, an error breakdown by category, and nearest-rank p50/p95/p99. Rows older than the retention window are pruned.
9. All four new flags default to `false`, and none is a required env key. With every Sprint 71 flag off, the full test suite passes and behavior matches Sprint 70.
10. `npm run build`, ESLint on changed files, `brat config validate`, `validate_deliverable.sh` and the full `npx jest` pass. The staging E2E scenarios in §8 pass, with evidence in `verification-report.md`.

## 8. Testing and Validation Strategy

**Unit (Jest; persistence and bus mocked, per CLAUDE.md)**
- `base-server-heartbeat.test.ts` (fake timers, the Sprint 70 bus-mock pattern): interval and payload; flag off or `0` means no timer; `close()` clears the timer before `stopped`; a publish failure is swallowed; the timer is `unref`'d. The api-gateway path (`publishLifecycleStarted`) gets heartbeats. The existing start-override source guard still passes.
- Coordinator heartbeat tests: one write per heartbeat; ignore rules for self, stale, stopped and out-of-order; recovery restores only `heartbeat.timeout` tools; `Promise.all` races for heartbeat vs stopped and monitor vs heartbeat, in both orders (LEARN-007).
- `heartbeat-monitor.test.ts`: the threshold formula, startup grace, Bits without a heartbeat interval skipped, no overlapping runs, deprecated and disabled tools untouched, `close()` clears the timer. The fake store is extended with `<`/`>=` on ISO strings, `orderBy` and `limit`.
- `tool-status-policy.test.ts`: transition table and execution policy for each status and lifecycle marker.
- Gateway gate tests: each status's outcome, no MCP call on fail-fast, cache invalidation, flag off unchanged.
- `tool-event-publisher.test.ts` plus integration tests: one event per tool per transition, publish after write, fail-open, schema validity.
- Metrics tests: categorizer table; aggregate math (the 40/10 case, percentiles, daily buckets, denied excluded); dirty-set throttling; retention paging; `execute` resolves while the metrics write is still pending; a rejected write doesn't change the result.
- Guards: the on-message ack guard covers the new heartbeat subscription. A new source guard asserts that no Sprint 71 flag is listed under `architecture.yaml` `env:`.

**Regression**: the full `npx jest`, `npm run build`, ESLint on changed files, `brat config validate`.

**Staging E2E (BL-016)**: agent-dev is unreliable (Sprint 70 REQ-005, standing feedback), so validation uses the `staging` context. Staging is shared, so the deploy plan is confirmed with the human first. Steps: apply migration 035 with psql. Set the four new flags in the worktree's `env/staging/` overlay. Deploy with `npm run brat -- bit deploy --all --loki --context staging` (Sprint 70 LEARN-004; the deploy restarts infrastructure). Verify with `fleet_logs`, read-only `psql` (`PGOPTIONS=default_transaction_read_only=on`) and NATS subject observation.

| # | Scenario | Pass condition |
|---|----------|----------------|
| 1 | Heartbeat happy path, 10 min | Every flagged Bit heartbeats at about 30 s; `lastHeartbeatAt` advances; 0 Bits or tools degraded |
| 2 | Crash: `docker kill` utility (SIGKILL, no `stopped`) | Within 150 s: utility `bit_registry` is `degraded`; all of its active tools are `degraded` with `degradedBy=heartbeat.timeout`; one `tool.updated.v1` per tool; other Bits unaffected |
| 3 | Execute a degraded tool | Attempted; `warn` logged; failure categorized; metric row has `toolStatus=degraded` |
| 4 | Recovery: `docker start` utility | `restart_detected`; tools `active`; `tool.updated.v1` (degraded→active) per tool |
| 5 | Graceful stop: `docker stop` scheduler; execute one of its tools; restart | Tools `deprecated` with one `tool.deprecated.v1` each; execution fails fast (<100 ms, no MCP call, LLM-readable text); restart reactivates them with `tool.updated.v1` |
| 6 | Metrics: 40 successful and 10 failing executions of one tool through tool-orchestrator | 50 raw rows; aggregate `errorRate 0.2`, breakdown, percentiles; readable through `tool.metrics` (if BL-012) |
| 7 | Orchestrator restart | No degradation during the grace period; self heartbeats skipped; 0 rows with origin `tool-orchestrator` (`importedAt` check, LEARN-002) |
| 8 | Chat round trip (LEARN-008) | `message_send` `@BitBrat` (platform `api`) gets a reply; llm-bot's tool count is unchanged against the BL-001 baseline |
| 9 | Flags off | Covered by unit tests. Staging keeps flags on unless the human directs otherwise |

## 9. Deployment Approach

- No production deployment. Merging is behavior-neutral: all four new flags default to `false`. Heartbeats **do** start wherever `ENABLE_BIT_LIFECYCLE_EVENTS=true` (staging today), but nothing degrades them without the monitor flag.
- Migration `035` is additive (`CREATE TABLE/INDEX IF NOT EXISTS`). On staging it is applied manually during BL-016, after the human confirms; staging has no migration tracking.
- The staging overlays live outside git (`env/staging/`). They are copied from the main checkout into the worktree in BL-001. At closeout, new flag values are copied back to the main checkout only with human approval, following Sprint 70 REQ-012.
- **Rollback**: set the affected Sprint 71 flags to `false` and redeploy. Degraded tools then stay `degraded` until their Bit's next heartbeat or restart. A one-line documented SQL resets `degradedBy=heartbeat.timeout` rows to `active`. Migration 035 tables are inert when the flag is off.

## 10. Completion Handoff and PR Policy

- Push behavior: AGENTS.md default. No intermediate pushes; push once when the work is complete, validated and verified (§2.8).
- PR desired: yes, same as Sprint 70 (approved REQ-003).
- PR owner and timing: human, against `main`, after the LLM pushes the verified branch (approved REQ-003). The LLM does not open a PR unless assigned.

## 11. Release Decision

- Release guidance defined: no. A version bump (`npm run release -- minor`) and the automated release on merge are human decisions. The LLM does not bump the version unless directed.
- Policy reference: CLAUDE.md "Version Management / Automated Releases"

## 12. Dependencies

| Dependency | Needed by | Status |
|------------|-----------|--------|
| Sprint 70 foundation (lifecycle events, coordinator, nested-path queries, `bit_registry`) | All | Merged in `53b1966d` (Release 0.52.0) |
| Human approval of D1–D10, PR policy, P2 inclusion | BL-002+ | Approved (REQ-003) |
| Staging reachable (`ssh root@staging.bitbrat.lan`), read-only access | BL-001, BL-016 | To verify in BL-001 |
| Local `gcloud auth print-access-token` (staging pre-deploy hook) | BL-016 | To verify before deploying |
| Human confirmation of the staging deploy plan, migration 035 and flag changes | BL-016 | Requested when BL-016 starts |

## 13. Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| False-positive degradation (GC pause, slow bus, orchestrator downtime) | High | Per-Bit timeout of `max(90 s, 3 × interval)`; startup grace; only heartbeat-capable Bits monitored; degraded tools still served and executed; 10-minute false-positive check on staging |
| Heartbeat after `stopped`, or an old instance's heartbeat after restart, flips state | High | Timer cleared before `stopped`; instance and stopped-instance ignore rules; race tests in both orders |
| JetStream retains heartbeats (18 Bits × 2/min ≈ 52k messages/day on staging) | Medium | BL-001 reads the stream limits (read-only). If retention is unbounded, document it and raise it with the human before BL-016; default interval stays 30 s |
| Status gate blocks a working tool because of a stale status | High | Gate behind its own flag; only `bit.stopped`, other deprecations and `disabled` fail fast, while `degraded` still executes; cache invalidation on transitions |
| Metrics writes add database load on the hot path | Medium | Fire-and-forget; aggregates throttled per tool; bounded queries; retention pruning; own flag |
| Shallow merge drops lifecycle fields (Sprint 70: reactivation drops `deprecatedBy`) | Medium | Always write the complete `lifecycle` object; unit tests assert full objects |
| Event storms (one event per tool on mass restart) | Low | About 260 events on a full redeploy; the publish timeout bounds each one; own flag |
| Single-replica assumption (`runExclusive` is per process) | Low | Unchanged from Sprint 70; documented |
| Staging is shared; `--all` restarts infrastructure | Medium | Deploy plan confirmed first; flags default off; rollback is flags off plus redeploy |

## 14. Definition of Done

AGENTS.md §3 Project-Wide DoD, with no overrides. Additionally: every backlog item is `done` with evidence, or `deferred`/`cancelled` with human direction; `validate_deliverable.sh` passes; staging E2E evidence is in `verification-report.md`; the branch is pushed per §10.
