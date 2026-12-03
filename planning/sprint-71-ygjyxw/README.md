# Sprint 71: Tool Lifecycle Reliability: Heartbeat & Graceful Degradation

**What**: Sprint 71 extends lifecycle handling to Bits that fail without warning, and to tool execution:
- Bits publish `internal.bit.heartbeat.v1`.
- tool-orchestrator degrades Bits that go silent (and their active tools), and restores them when they return. It also heals lost `started` events from heartbeats.
- `ToolGateway.execute` enforces tool status, failing fast with LLM-readable errors.
- Every tool status change is published as `internal.tool.{registered,updated,deprecated,removed}.v1`.
- Every execution is recorded for per-tool error rates, latency percentiles and error breakdowns (`tool.metrics`).
- Heartbeat messages expire from the NATS stream after max(5 min, 3 × interval) (amendment BL-018).
- Every message on the NATS stream is kept 7 days, then deleted (`max_age`, amendment BL-019).
- Tools served by tool-orchestrator over MCP receive their arguments again (amendment BL-020, a pre-existing bug found on staging).
- The LLM sees each relayed tool's parameters again (amendment BL-021, also pre-existing).

**How**: Six feature flags, all default `false`; four are new. Each can be enabled or rolled back on its own.

**Status**: Implementation complete: BL-001 to BL-013, plus amendments BL-018 (heartbeat message expiry, REQ-018) BL-019 (7-day stream retention, REQ-020), BL-020 (MCP tool arguments, REQ-025) and BL-021 (tool parameters for the LLM, REQ-027). Documentation and validation are BL-014/BL-015. Staging E2E (BL-016) passed on three deploys: S1–S8, stream retention, and both MCP fixes ([verification report](verification-report.md)). **Complete** (human declaration 2026-12-03, `completionMode: normal`; REQ-030).

**Reference**: [Tool Orchestrator Guide → Tool Reliability](../../documentation/guides/tool-orchestrator.md#tool-reliability-heartbeats-degradation-status-enforcement-events-metrics) · [Topic Catalog → Tool Lifecycle Topics](../../documentation/reference/topic-catalog.md#tool-lifecycle-topics) · [Execution plan](execution-plan.md) · [Backlog](backlog.yaml) · [Request log](request-log.md) · Architecture: `planning/sprint-69-jgzfwu/technical-architecture.md`

## Deliverables

| Backlog | Deliverable | Key files | Commit |
|---|---|---|---|
| BL-001 | Staging read-only baseline; worktree overlay copy | `request-log.md` REQ-004 | (no code) |
| BL-002 | Heartbeat fields, tool event types, guards, schemas, topics, catalog | `src/types/events.ts`, `documentation/schemas/tool-lifecycle-event.v1.json`, `architecture.yaml`, `topic-catalog.md` | `3dd9596a` |
| BL-003 | Four flags; validated optional numeric settings | `src/common/feature-flags.manifest.json`, `src/common/tool-lifecycle-config.ts` | `3dd9596a` |
| BL-004 | `degraded` status, status policy, serving rule, complete lifecycle objects | `modules/lifecycle/tool-status-policy.ts` | `138c4275` |
| BL-005 | Bit heartbeat publishing | `src/common/base-server.ts` | `81b5d96e` |
| BL-006 | Heartbeat handler (one write per beat), recovery, transition hook | `modules/lifecycle/bit-lifecycle-coordinator.ts` | `918ad732` |
| BL-007 | Heartbeat timeout monitor | `modules/lifecycle/heartbeat-monitor.ts` | `960a88ef` |
| BL-008 | Execution status gate, `ToolUnavailableError`, cache invalidation, REST 503 | `modules/gateway/tool-gateway.ts`, `tool-unavailable-error.ts` | `d78c24e1` |
| BL-009 | `ToolEventPublisher`, emission map, registry removal observer | `modules/registry/tool-event-publisher.ts`, `tool-registry.ts` | `16dec761` |
| BL-010 | Metrics tracker, error categorizer, migration 035 | `modules/metrics/*`, `migrations/035-create-tool-execution-metrics.sql` | `b7594fcc` |
| BL-011 | One metric per `execute` outcome | `modules/gateway/tool-gateway.ts` | `d5b9fa46` |
| BL-012 (P2) | `tool.metrics` read tool | `tool-orchestrator-service.ts`, `modules/metrics/metrics-query.ts` | `7baed2d2` |
| BL-013 (P2) | Heartbeat-driven self-healing (`instanceStartedAt`) | coordinator, `events.ts`, `base-server.ts` | `d7a4d53c` |
| BL-018 (amendment) | Heartbeat message expiry: `PublishOptions.ttlSeconds`; the NATS driver enables `allow_msg_ttl` lazily and sends `Nats-TTL` | `src/services/message-bus/{index,nats-driver}.ts`, `base-server.ts`, `verify-nats-message-ttl.js` | `2f419729` |
| BL-019 (amendment) | 7-day stream retention: the NATS driver creates `BITBRAT` with `max_age` 7 days and corrects an existing stream; `NATS_STREAM_MAX_AGE_SECONDS` override | `src/services/message-bus/nats-driver.ts`, `verify-nats-message-ttl.js` | `405673ba` |
| BL-020 (amendment) | MCP tool arguments: registry tools register with the SDK's `fromJsonSchema()` permissive schema so the SDK passes `(args, ctx)`; own tools read `(args, ctx)` | `src/apps/tool-orchestrator-service.ts` | `2dcff5b9` |
| BL-021 (amendment) | Registry tools advertise their stored schema in `tools/list` (`registryToolInputSchema`: unwrap `{ jsonSchema }`, drop `$schema`, empty fallback, no validation here) | `modules/registry/registry-tool-schema.ts`, `tool-orchestrator-service.ts` | `c6022872` |

## Feature Flags

| Env var | Manifest key | Default | Where |
|---|---|---|---|
| `ENABLE_BIT_LIFECYCLE_EVENTS` (Sprint 70) | `bit.lifecycle.events.enabled` | `false` | Bits: now also heartbeats |
| `ENABLE_LIFECYCLE_TOOL_DISCOVERY` (Sprint 70) | `tool.lifecycle.discovery.enabled` | `false` | tool-orchestrator: now also records heartbeats |
| `ENABLE_TOOL_HEARTBEAT_MONITOR` | `tool.heartbeat.monitor.enabled` | `false` | tool-orchestrator |
| `ENABLE_TOOL_STATUS_ENFORCEMENT` | `tool.status.enforcement.enabled` | `false` | tool-orchestrator |
| `ENABLE_TOOL_LIFECYCLE_EVENTS` | `tool.lifecycle.events.enabled` | `false` | tool-orchestrator |
| `ENABLE_TOOL_EXECUTION_METRICS` | `tool.execution.metrics.enabled` | `false` | tool-orchestrator (needs migration 035) |

The heartbeat message TTL is derived, not configured: max(300 s, 3 × `BIT_HEARTBEAT_INTERVAL_MS`). It is active wherever heartbeats are on.

Optional settings: `NATS_STREAM_MAX_AGE_SECONDS` (604800 = 7 days; 120 to 31536000), `BIT_HEARTBEAT_INTERVAL_MS` (30000; 0 = off), `BIT_HEARTBEAT_TIMEOUT_MS` (90000), `HEARTBEAT_CHECK_INTERVAL_MS` (60000), `TOOL_METRICS_AGGREGATE_INTERVAL_MS` (60000), `TOOL_METRICS_RETENTION_DAYS` (30). None of the flags or settings is listed under `env:` in `architecture.yaml`, because listed keys are required; a source-guard test enforces this.

## Design Decisions and Deviations

### Approved decisions D1–D10 (REQ-003)

| Ref | Decision |
|---|---|
| D1 | `degraded` added to `ToolStatus`. The TA's `inactive` is `disabled`, and its `removed` is a deleted row. Degraded tools stay served. |
| D2 | Liveness is per Bit (`bit_registry`), one write per heartbeat. No per-tool `lastSeenAt`. |
| D3 | Heartbeat timer in `publishLifecycleStarted()`, cleared before `stopped`; `heartbeatIntervalMs` advertised. |
| D4 | Separate monitor flag; per-Bit timeout `max(90 s, 3 × interval)`; startup grace; no overlap. |
| D5 | Recovery restores exactly the heartbeat-degraded tools; ignore rules for self, stale, stopped and out-of-order heartbeats. |
| D6 | Status gate in `ToolGateway.execute`: `degraded` warns; Bit-stopped, other deprecations and `disabled` fail fast with no MCP call; results are never rewritten; cache invalidation. |
| D7 | Tool events after the write, fail-open. A heartbeat timeout publishes `tool.updated.v1`, not `tool.deprecated.v1`. |
| D8 | Metrics in migration 035; fire-and-forget; dirty-set aggregation; `errorRate = (error + unavailable) / (success + error + unavailable)`. |
| D9 | `tool.metrics` read tool. |
| D10 | Four default-off flags via env overlays; optional numeric settings. |

### Recorded during implementation (refinements within approved scope)

| Ref | Change | Why | Turn |
|---|---|---|---|
| Heartbeat correlationId | `bit-<bit>-<instance>-heartbeat-<seq>`, unique per beat | Redis idempotency (on in staging and local, TTL 300 s) keys on topic + correlationId; a stable id would drop heartbeats and degrade every live Bit | REQ-005 |
| Tool event `source.type` | Registry `ToolSource` (`mcp`/`internal`/`composition`), not `bit`/`external-mcp` | The orchestrator can't tell a Bit from an external MCP server at row creation | REQ-005 |
| Stop while degraded | `bit.stopped` also deprecates heartbeat-degraded tools | A Bit that stopped should fail fast, not warn and execute | REQ-006, REQ-008 |
| Per-Bit startup grace | The grace is each Bit's own timeout, not one global value | Bits with longer intervals would otherwise be evaluated too early | REQ-009 |
| Latency statistics | Over executions that ran (success and error) | 0 ms fail-fast refusals and denials would skew percentiles | REQ-012 |
| `denied` outcome | Also covers an unknown `modelId` | Rejected before execution; says nothing about the tool's reliability | REQ-013 |
| Heartbeat `mcpAuth` | Added (additive) | A promoted heartbeat must create a server record with the auth reference | REQ-015 |
| REST 503 | `ToolUnavailableError` → 503 with `code`/`toolStatus` | Otherwise 500 (the message matched neither heuristic) | REQ-010 |
| Adjacent fixes | 60 s cache-refresh interval stored and cleared; `tool.update_config` invalidates the gateway cache | Timer leak; 5-minute config lag | REQ-009, REQ-010 |
| Test fixture | Fake store mirrors Postgres comparisons, text `orderBy`, and truthy-only `LIMIT` | Tests must not pass against semantics production lacks | REQ-008, REQ-012 |

### Amendment (REQ-018): heartbeat message expiry (BL-018)

| Item | Decision | Why |
|---|---|---|
| Mechanism | JetStream per-message TTL (`Nats-TTL`, NATS 2.11+) on heartbeats only. No stream-wide `max_age`. | The human ruled out persistent heartbeats. A per-message TTL bounds them without changing retention for any other event on shared staging. |
| TTL | max(300 s, 3 × interval), 300 s by default. At most about 10 heartbeats per Bit stay in the stream. | It must outlast a tool-orchestrator restart; an older heartbeat is useless. |
| Stream setting | The driver turns `allow_msg_ttl` on lazily, at the first TTL publish, and changes nothing else. | `BITBRAT` is created by code, not by infrastructure, and is never updated otherwise. |
| Irreversible | The server refuses to turn `allow_msg_ttl` off again. The stream then needs NATS 2.11+ (`_nats.req.level: 1`). | Verified on a local 2.15.3 server; listed in the BL-016 deploy plan. |
| Fallback | On NATS older than 2.11, heartbeats are published without a TTL and a warning is logged. | Liveness matters more than retention; verified against a local 2.10 server. |

REQ-020 later added the stream-wide `max_age` as well (BL-019, below). The heartbeat TTL stays: 7 days of heartbeats would still be about 385k messages.

### Amendment (REQ-020): 7-day stream retention (BL-019)

| Item | Decision | Why |
|---|---|---|
| Mechanism | `max_age` 7 days on `BITBRAT`: set when the stream is created, and when a Bit starts and finds a different value. Nothing else in the stream changes. | The human directed 7-day retention across the board. 7 days is the `retention: 604800` that `architecture.yaml` declares; a unit test keeps the code default equal to it. |
| Override | `NATS_STREAM_MAX_AGE_SECONDS`, 120 s to 365 days. Any other value falls back to 7 days with a warning. | No setting can turn the limit off. |
| Concurrent starts | The TTL update (BL-018) also writes `max_age`; a failed `max_age` update is retried once with a fresh read. | nats.js `streams.update()` writes back the whole config it read, so Bits starting together could otherwise undo each other's change. |
| Effect on deploy | NATS deletes messages older than 7 days as soon as the setting applies. | Staging's stream holds data from 2026-11-25; all consumers were caught up (REQ-018). Event history is in Postgres. |
| Pub/Sub | No change. | Its subscriptions already keep unacknowledged messages for the default 7 days. |

### Amendment (REQ-025): MCP tool arguments (BL-020)

| Item | Decision | Why |
|---|---|---|
| Finding | No tool served by tool-orchestrator over MCP received its arguments. Pre-existing (Sprint 65 HOTFIX-007, `@modelcontextprotocol/server` 2.0.0). | Staging: 5 LLM `generate_image` calls on 2026-12-01 failed with "prompt … received undefined"; `tool.metrics` ignored `toolId` (REQ-024). |
| Registry tools (llm-bot path, namespace endpoints) | Register with `fromJsonSchema({ type: 'object', properties: {} })`. | Without a schema the SDK calls the callback with only `ctx`, which has no arguments. This schema accepts any object, advertises the same empty-properties schema, and leaves validation to the source Bit. |
| Own tools | Read `(args, ctx)`. | They were registered with their Zod schema, so the SDK already passed validated arguments first; the code read them from the wrong parameter. |

### Amendment (REQ-027): tool parameters for the LLM (BL-021)

| Item | Decision | Why |
|---|---|---|
| Finding | The LLM saw no parameters for any relayed tool and called them with `{}`. Pre-existing since the Sprint 68 renaming. | llm-bot looks schemas up by an id derived from the MCP name, which no longer matches any registry id (293/293 fell back on staging), so it used tool-orchestrator's empty schema (REQ-026). |
| Fix location | tool-orchestrator advertises each registry tool's stored schema; llm-bot unchanged. | tool-orchestrator knows which row it serves; llm-bot's bridge already uses the MCP schema when its lookup misses; every MCP client benefits. |
| Normalization | Unwrap the stored AI SDK wrapper `{ jsonSchema }`, drop the root `$schema`, require an object root; otherwise advertise the empty schema. | 258/259 staging rows store the wrapper. Checked all 259 before deploying: 0 fallbacks. |
| Validation | None at tool-orchestrator. | The source Bit validates; a stale stored schema must not reject a valid call. |
| Cost | About 42 KB (≈10k tokens) more tool definitions on every LLM request: llm-bot sends all ~293 tools. | Inherent in showing the parameters; see follow-ups. |

## Testing

| Layer | Location | Coverage |
|---|---|---|
| Contracts | `src/types/__tests__/tool-lifecycle-events.test.ts` | Guards + ajv validation against both JSON schemas |
| Flags/config | `src/common/__tests__/feature-flags-sprint71.test.ts` | Defaults, the architecture.yaml source guard, numeric parsing |
| Heartbeats | `src/common/__tests__/base-server-heartbeat.test.ts` | Interval, payload, ordering with `stopped`, fail-open, no pile-up, api-gateway path |
| Status policy | `modules/lifecycle/__tests__/tool-status-policy.test.ts` | Transitions, execution policy, serving, complete lifecycle objects |
| Coordinator | `bit-lifecycle-coordinator-heartbeat.test.ts`, `-self-healing.test.ts`, `heartbeat-monitor.test.ts` | One write per beat, ignore rules, recovery, monitor formula and grace, races in both orders, promotion |
| Gateway | `tool-gateway-status-gate.test.ts`, `tool-gateway-metrics.test.ts` | Each status, no MCP call on fail-fast, cache invalidation, each metrics outcome, fire-and-forget, end-to-end 40/10 → 0.2 |
| Events | `modules/registry/__tests__/tool-event-publisher.test.ts`, `tool-registry-removal.test.ts` | Emission map, after-write ordering, one event per tool, fail-open, schema validity |
| Metrics | `modules/metrics/__tests__/*` | Categorizer table, aggregate math, throttling, retention paging, `tool.metrics` |
| Message TTL | `src/services/message-bus/__tests__/nats-driver-message-ttl.test.ts`; [`verify-nats-message-ttl.js`](verify-nats-message-ttl.js) against real NATS 2.15.3 and 2.10 | Lazy enable, only one setting changed, shared attempt, fallback and backoff, re-enable after 10166, expiry on a real server |
| MCP arguments and schemas | `src/apps/tool-orchestrator-service/__tests__/mcp-own-tool-arguments.test.ts` (real SDK, in-memory transport); `modules/registry/__tests__/registry-tool-schema.test.ts` | Own tool args and `_meta`, schema rejection, `tool.metrics` `toolId`, aggregated and namespace paths (BL-020: 4 fail on the old code); stored schema in `tools/list`, no validation of stale arguments, normalization and fallbacks (BL-021) |
| Stream retention | `src/services/message-bus/__tests__/nats-driver-stream-retention.test.ts`; the same real-server script | Create and correct `max_age`, override validation, both read-modify-write races, `architecture.yaml` parity; on real servers: 7 days applied with nothing else changed, 5 rounds × 8 concurrent processes, older messages deleted when applied |
| Sprint gate | [`validate_deliverable.sh`](validate_deliverable.sh) | Build, lint, config, contract checks, targeted and full Jest; `NATS_VERIFY_URL` adds the real-server TTL and `max_age` checks |
| End-to-end | Staging (BL-016) | Execution plan §8 scenarios 1–9 |

## Rollback

Set the affected flags to `false` and redeploy. Turn `ENABLE_TOOL_HEARTBEAT_MONITOR` off **before** turning `ENABLE_BIT_LIFECYCLE_EVENTS` off; otherwise silent Bits are degraded. Degraded tools still execute and recover on their Bit's next heartbeat or restart. The guide has a one-statement SQL reset under [Enable / Roll Back (Sprint 71)](../../documentation/guides/tool-orchestrator.md#enable--roll-back-sprint-71). Migration 035 is additive and inert while metrics are off.

## Follow-ups (candidates, not committed)

- `router.dlq.v1` volume on staging: about 48.8k of 153k messages, roughly one per ingress message. event-router routes chat without `@BitBrat` there. They are now kept 7 days (BL-019), but still about a third of the stream.
- LLM token cost: llm-bot sends all ~293 tools with full schemas (≈10k tokens) on every request; enable or tune `LLM_BOT_BEHAVIORAL_TOOL_FILTER_ENABLED`-style selection.
- llm-bot's registry schema lookup (`mapToolNameToRegistryId`) never matches and logs 293 `schema_fallback` debug lines per request; remove it or key it on an id from tool-orchestrator.
- `docker stop` always ends in SIGKILL after 10 s: `close()` never exits the process (REQ-024).
- llm-bot consuming `internal.tool.*.v1` or `tools/list_changed` (Sprint 70 FOLLOW-010).
- Schema and description change detection on re-discovery, which would add `tool.updated.v1` for schema changes.
- HealthUpdater using `tool_metrics_aggregates` instead of Loki.
- Multi-replica tool-orchestrator: per-Bit serialization is per process.
