# Tool Lifecycle Migration Guide (for Bit Authors)

How an existing Bit joins the event-driven tool lifecycle (Sprints 70–72): turn on **Bit lifecycle events and heartbeats** so tool-orchestrator discovers, degrades, deprecates and recovers your tools automatically; consume **tool lifecycle events on the v2 topics** if you react to tool changes; and move off the legacy `internal.mcp.registration.v1` path before it is removed. Most Bits need no code change: everything is in the `Bit` base class and behind flags. The exceptions are Bits that override `start()` or `close()`, and consumers of the retired v1 tool events.

## Contents

- [1. Enable lifecycle events and heartbeats](#1-enable-lifecycle-events-and-heartbeats)
- [2. Bits that override start() or close()](#2-bits-that-override-start-or-close)
- [3. Testing lifecycle events](#3-testing-lifecycle-events)
- [4. Tool reliability flags (Sprint 71)](#4-tool-reliability-flags-sprint-71)
- [5. Consuming tool lifecycle events (v2)](#5-consuming-tool-lifecycle-events-v2)
- [6. Moving off internal.mcp.registration.v1](#6-moving-off-internalmcpregistrationv1)
- [7. Deprecation timeline](#7-deprecation-timeline)

## 1. Enable lifecycle events and heartbeats

| Flag (env) | Default | Where | Effect |
|------------|---------|-------|--------|
| `bit.lifecycle.events.enabled` (`ENABLE_BIT_LIFECYCLE_EVENTS`) | `false` | every Bit (`env/<ctx>/global.yaml`) | Bits publish `internal.bit.started.v1` after startup, `internal.bit.stopped.v1` on graceful shutdown, and `internal.bit.heartbeat.v1` every `BIT_HEARTBEAT_INTERVAL_MS` |
| `tool.lifecycle.discovery.enabled` (`ENABLE_LIFECYCLE_TOOL_DISCOVERY`) | `false` | tool-orchestrator | Discover tools from `started`, deprecate on `stopped`, record heartbeats |

| Setting | Default | Notes |
|---------|---------|-------|
| `BIT_HEARTBEAT_INTERVAL_MS` | `30000` | `0` disables heartbeats for that Bit; each heartbeat expires on NATS after `max(5 min, 3 × interval)` |
| `BIT_HEARTBEAT_TIMEOUT_MS` | `90000` | tool-orchestrator; effective timeout is `max(this, 3 × the Bit's interval)` |

A Bit that extends `Bit` and calls `super.start()` needs nothing else: `start()` publishes the MCP registration, then `started` (which advertises `heartbeatIntervalMs`), then starts the heartbeat timer; `close()` stops the timer and publishes `stopped`. All publishing is fail-open and never blocks startup or shutdown. Flags and settings are env overlay values, **never** `architecture.yaml` `env:` keys (listed keys become required).

## 2. Bits that override start() or close()

A behavior in `Bit.start()` or `Bit.close()` does not reach a Bit that overrides the method without calling `super` (Sprint 70 LEARN-001).

- **`start()` override without `super.start()`** (for example api-gateway, which owns its HTTP and WebSocket listener): once listening, call
  ```typescript
  await this.publishRegistration();     // while internal.mcp.registration.v1 still exists
  await this.publishLifecycleStarted(); // started + heartbeats
  ```
  `publishLifecycleStarted()` is idempotent per process and also starts the heartbeat timer. Without it, tool-orchestrator never sees the Bit on the lifecycle path and `close()` publishes no `stopped`.
- **`close()` override**: call `await super.close(reason)`; it stops heartbeats and publishes `stopped` (graceful) before shutting resources down.
- **Source guard**: `src/common/__tests__/base-server-lifecycle-events.test.ts` fails when a Bit in `src/apps` overrides `start()` and calls neither `super.start()` nor `publishLifecycleStarted()`.

## 3. Testing lifecycle events

**Locally**: set `ENABLE_BIT_LIFECYCLE_EVENTS: true` and `ENABLE_LIFECYCLE_TOOL_DISCOVERY: true` in `env/local/*.yaml`, deploy, then:
- tool-orchestrator logs `bit_lifecycle.started_received` / `bit_lifecycle.server_record_upserted` and then `bit_lifecycle.heartbeat_recorded` for your Bit;
- `bit_registry` has a document for your Bit with `status: active`, `instanceId`, `lastHeartbeatAt`;
- `platform_tool_registry` rows with `sourceMetadata.mcpServer.name = <bit>` are `active`.

**Staging**: same checks, read-only (`psql` with `PGOPTIONS='-c default_transaction_read_only=on'`). Stop the container (`docker stop`) → tools `deprecated (bit.stopped)`; start it → `active`. Kill it (`docker kill`) → after the heartbeat timeout tools are `degraded (heartbeat.timeout)`; restart → `active`.

**Unit tests**: assert your Bit's `start()` path reaches `publishLifecycleStarted()` (see the source guard above); the base class behavior is covered by `base-server-lifecycle-events.test.ts` and `base-server-heartbeat.test.ts`.

## 4. Tool reliability flags (Sprint 71)

| Flag (env) | Effect |
|------------|--------|
| `tool.heartbeat.monitor.enabled` (`ENABLE_TOOL_HEARTBEAT_MONITOR`) | tool-orchestrator degrades the tools of Bits that stop heartbeating |
| `tool.status.enforcement.enabled` (`ENABLE_TOOL_STATUS_ENFORCEMENT`) | Execution fails fast on stopped, deprecated and disabled tools; degraded tools run with a warning |
| `tool.lifecycle.events.enabled` (`ENABLE_TOOL_LIFECYCLE_EVENTS`) | tool-orchestrator publishes tool lifecycle events (v2 since Sprint 72); llm-bot refreshes its tool list on them |
| `tool.execution.metrics.enabled` (`ENABLE_TOOL_EXECUTION_METRICS`) | Per-execution metrics (`tool_execution_metrics`, migration 035) and aggregates (`tool.metrics`) |

Details: [tool-orchestrator guide](tool-orchestrator.md#tool-reliability-heartbeats-degradation-status-enforcement-events-metrics).

## 5. Consuming tool lifecycle events (v2)

Since Sprint 72, tool lifecycle events are **InternalEventV2** events on `internal.tool.{registered,updated,deprecated,removed}.v2` (`type: tool.<eventType>.v2`). The plain-JSON v1 topics are no longer published.

| v1 (Sprint 71) | v2 (Sprint 72) |
|----------------|----------------|
| Topic `internal.tool.<type>.v1` | `internal.tool.<type>.v2` |
| Body fields at the root | Same fields in `event.payload` (`eventType`, `eventId`, `toolId`, `origin?`, `trigger`, per-type fields) |
| `correlationId` in the body | `event.correlationId` (the cause's: Bit lifecycle event, heartbeat timeout, import request) |
| `timestamp` | `event.ingress.ingressAt` |
| `isToolLifecycleEventV1` | `isToolLifecycleEventV2` (`src/types/events.ts`) |
| Schema `tool-lifecycle-event.v1.json` | `tool-lifecycle-event.v2.json` |

New triggers: `import`, `external.unreachable`, `external.recovered` (imported external servers). **Dedupe**: several events share one correlationId (one per tool), so dedupe on `payload.eventId`; the bus `idempotencyKey` attribute is that eventId, and the platform's Redis idempotency honours it. Subscribe with `ack: 'explicit'` and ack in `finally`:

```typescript
await this.onMessage({ destination: INTERNAL_TOOL_REGISTERED_V2, queue: 'my-bit.tool-events', ack: 'explicit' }, async (event, _attrs, ctx) => {
  try {
    if (isToolLifecycleEventV2(event)) handle(event.payload);
  } finally {
    await ctx.ack();
  }
});
```

Reference consumer: `src/services/llm-bot/tool-refresh.ts`. Topic details: [Topic Catalog](../reference/topic-catalog.md#tool-lifecycle-topics).

## 6. Moving off internal.mcp.registration.v1

Today every MCP-enabled Bit publishes both `internal.mcp.registration.v1` (legacy, Sprint 65) and `internal.bit.started.v1`; tool-orchestrator handles either. To be ready for removal:

1. Turn on `ENABLE_BIT_LIFECYCLE_EVENTS` (all Bits) and `ENABLE_LIFECYCLE_TOOL_DISCOVERY` (tool-orchestrator) in every environment.
2. Verify each Bit appears in `bit_registry` with `active` status and its tools are discovered (section 3).
3. Remove any custom code that publishes or consumes `internal.mcp.registration.v1` directly; rely on `started`/`stopped`/heartbeat. Bits that override `start()` keep calling `publishLifecycleStarted()`; the `publishRegistration()` call goes away with the topic.
4. Imported external servers do not use either path; they come from import requests ([guide](external-mcp-import.md)).

## 7. Deprecation timeline

Decided by the human in Sprint 72 (request log REQ-008): **the implementation plan's Phase 3 conditions apply, and `internal.mcp.registration.v1` is removed no earlier than 90 days after Sprint 72 merges.** Phase 3 (`planning/sprint-69-jgzfwu/implementation-plan.md`):

1. Mark `internal.mcp.registration.v1` as deprecated in `architecture.yaml`.
2. Add deprecation warnings in logs.
3. Set the deprecation date (at least 90 days after Sprint 72 completion).
4. Remove the old registration path after the deprecation period.

The removal date itself is set when Phase 3 starts; it is not fixed by this guide. `DEPRECATE_MCP_REGISTRATION_V1` is not implemented yet.
