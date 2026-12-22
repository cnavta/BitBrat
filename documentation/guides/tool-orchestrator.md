# Tool Orchestrator Guide
## Unified Tool Execution Engine

**Sprint 60**: Centralized tool execution with retry logic, graceful degradation, and per-step RBAC validation

**Purpose**: Execute all tool types (MCP, internal, composition) through a single, reliable gateway with comprehensive error handling, RBAC enforcement, and observability.

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Tool Discovery & Bit Lifecycle](#tool-discovery--bit-lifecycle) (Sprint 70)
4. [Tool Reliability: Heartbeats, Degradation, Status Enforcement, Events, Metrics](#tool-reliability-heartbeats-degradation-status-enforcement-events-metrics) (Sprint 71)
5. [External MCP Import](#external-mcp-import-sprint-72) (Sprint 72)
5a. [MCP Endpoints: Root and Namespaces](#mcp-endpoints-root-and-namespaces-sprint-73) (Sprint 73)
6. [Execution Types](#execution-types)
7. [Retry Logic](#retry-logic)
8. [Graceful Degradation](#graceful-degradation)
9. [RBAC Validation](#rbac-validation)
10. [Performance](#performance)
11. [API Reference](#api-reference)
12. [Troubleshooting](#troubleshooting)

---

## Overview

The Tool Orchestrator (`tool-orchestrator-service`) is the **single source of truth** for tool execution in the BitBrat platform. It handles three execution types through a unified interface:

1. **MCP Tools** - External tools via Model Context Protocol servers
2. **Internal Tools** - Platform-native functions (progress updates, metadata operations)
3. **Compositions** - Multi-step workflows with sequential/parallel/conditional execution

### Key Features

- **Retry Logic**: Exponential backoff for transient errors (network, timeout, 5xx)
- **Graceful Degradation**: Partial success handling for parallel executions
- **Per-Step RBAC**: Security-critical validation for every composition step
- **Comprehensive Logging**: Full observability via Loki integration
- **Performance**: P95 latency < 1ms for internal tools, < 100ms including MCP calls
- **Fail-Fast**: Immediate rejection for non-transient errors (RBAC, validation)
- **Lifecycle Reliability** (Sprint 71): Bit heartbeats, degradation of silent Bits, status-aware execution, tool lifecycle events, per-tool execution metrics (all flag-gated)

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                     Tool Orchestrator                           │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐ │
│  │                    ToolGateway                            │ │
│  │                                                           │ │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  │ │
│  │  │              │  │              │  │              │  │ │
│  │  │ MCP Executor │  │   Internal   │  │ Composition  │  │ │
│  │  │              │  │   Executor   │  │   Executor   │  │ │
│  │  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘  │ │
│  │         │                 │                 │          │ │
│  │         │                 │                 │          │ │
│  │         ▼                 ▼                 ▼          │ │
│  │  ┌──────────────────────────────────────────────────┐ │ │
│  │  │            Retry Logic & Error Handling          │ │ │
│  │  └──────────────────────────────────────────────────┘ │ │
│  │                          │                            │ │
│  │                          ▼                            │ │
│  │  ┌──────────────────────────────────────────────────┐ │ │
│  │  │            RBAC Validation Layer                 │ │ │
│  │  └──────────────────────────────────────────────────┘ │ │
│  └───────────────────────────────────────────────────────┘ │
│                                                             │
│  ┌────────────────────┐      ┌──────────────────────────┐ │
│  │   ToolRegistry     │◄─────┤   MCP Client Manager     │ │
│  │   (PostgreSQL)     │      │   (MCP Connections)      │ │
│  └────────────────────┘      └──────────────────────────┘ │
└─────────────────────────────────────────────────────────────┘
         │                                     │
         │ Log Events                          │ MCP Protocol
         ▼                                     ▼
  ┌──────────────┐                    ┌───────────────────┐
  │     Loki     │                    │   MCP Servers     │
  │ (Observabi.) │                    │ (External Tools)  │
  └──────────────┘                    └───────────────────┘
```

### Core Components

| Component | Responsibility |
|-----------|---------------|
| **ToolGateway** | Main execution orchestrator, routes to appropriate executor |
| **MCP Executor** | Calls external MCP servers with timeout enforcement |
| **Internal Executor** | Executes platform-native tool handlers |
| **Composition Executor** | Manages multi-step workflows (sequential/parallel/conditional) |
| **Retry Logic** | Exponential backoff for transient errors |
| **RBAC Validator** | User role + model tier enforcement |
| **ToolRegistry** | Tool metadata, health status, configuration |
| **MCP Client Manager** | Maintains connections to MCP servers |
| **ToolObserver** | Logs execution events to Loki |

---

## Tool Discovery & Bit Lifecycle

**What**: tool-orchestrator learns about Bits and their MCP tools from message-bus events. Since Sprint 70, Bits can also announce their lifecycle (`internal.bit.started.v1`, `internal.bit.stopped.v1`). tool-orchestrator then discovers a Bit's tools when it starts, marks them `deprecated` (never deletes them) when it stops, and reactivates them when the Bit restarts.
**How**: Both discovery paths write the same `service_registry` record. `RegistryWatcher` → `McpClientManager` connect and import tools into `platform_tool_registry`.
**Why**: The old registration-only path never re-discovered restarted Bits, never noticed stopped Bits, and imported tool-orchestrator's own tools (Sprint 68 corruption).

### Discovery Paths

| Path | Trigger | Gate | Writes | Notes |
|---|---|---|---|---|
| Registration (legacy) | `internal.mcp.registration.v1` on Bit start | always on | `service_registry` (skipped if url/transport/roles/context unchanged) | Never re-discovers a restarted Bit |
| Lifecycle (Sprint 70) | `internal.bit.started.v1` / `internal.bit.stopped.v1` | 2 feature flags (below) | `bit_registry`, `service_registry`, tool `status` | Runs alongside registration (dual path) |
| Persisted records | `RegistryWatcher` polls `service_registry` (5s) | always on | none | Reconnects whenever a record's JSON changes |

**Circular-import guard (always on)**: tool-orchestrator ignores its own name on every path. Each skip logs `bit_lifecycle.skipping_self` at warn.

### Feature Flags

| Manifest key | Env var | Default | Set on | Effect |
|---|---|---|---|---|
| `bit.lifecycle.events.enabled` | `ENABLE_BIT_LIFECYCLE_EVENTS` | `false` | Bits (`env/<ctx>/global.yaml`) | Bits publish started/stopped |
| `tool.lifecycle.discovery.enabled` | `ENABLE_LIFECYCLE_TOOL_DISCOVERY` | `false` | tool-orchestrator (`env/<ctx>/tool-orchestrator.yaml` or `global.yaml`) | tool-orchestrator subscribes to lifecycle events |

> ⚠️ Do **not** add these to `env:` lists in `architecture.yaml`. Every listed key is required, and `Bit.ensureRequiredEnv` exits when one is missing. Env-overlay values reach containers without being listed.

> ℹ️ On docker-compose contexts (local, staging), `brat bit deploy` merges **every** `env/<ctx>/*.yaml` overlay into one shared `.env.brat` that all containers load. A flag in `reflex.yaml` reaches every container recreated afterward, so per-service overlay files do not scope a flag to one Bit. Only redeployed containers pick up a change.

**Prerequisite migrations** (apply before enabling discovery): `migrations/033-add-tool-registry-origin-server-index.sql` (origin index) and `migrations/034-create-bit-registry.sql` (`bit_registry` table). The DocumentStore does not create tables.

### Event Handling

`internal.bit.started.v1` (`BitLifecycleCoordinator.handleStarted`):

| Condition | Outcome | Effect |
|---|---|---|
| Invalid payload / own name | `invalid` / `self` | None |
| Same `instanceId` as `bit_registry` | `duplicate` | None (redelivery) |
| Older timestamp than the current instance | `stale` | None (late delivery from an older instance) |
| Bit not in `bit_registry` | `registered` | Record Bit; write `service_registry` only if missing, inactive, different URL, or missing auth reference |
| New `instanceId` for a known Bit | `restarted` | Log `bit_lifecycle.restart_detected`; **force** `service_registry` write (re-discovery); reactivate tools tagged `lifecycle.deprecatedBy = bit.stopped` |
| `mcpExposure: none` | `registered`/`restarted` | `bit_registry` only |

`internal.bit.stopped.v1` (`BitLifecycleCoordinator.handleStopped`):

| Condition | Outcome | Effect |
|---|---|---|
| Invalid / own name | `invalid` / `self` | None |
| Bit not in `bit_registry` | `unknown` | None (instance can't be verified) |
| `instanceId` ≠ current instance | `stale` | None (e.g. old container's stop during a rolling restart) |
| Already stopped | `duplicate` | None |
| Current instance | `stopped` | `bit_registry.status = stopped`; the Bit's **active** tools become `deprecated` with a `lifecycle` tag (manual deprecations, disabled tools and other Bits' tools are untouched; nothing is deleted); `service_registry` record becomes `inactive`, so the watcher disconnects |

**What clients see**: tool-orchestrator offers MCP clients (SSE server, `/mcp`, `/mcp/<namespace>`) `active` and (Sprint 71) `degraded` tools plus tools deprecated because their Bit stopped (`lifecycle.deprecatedBy = 'bit.stopped'`). `disabled` tools and other deprecations (manual, `cleanup.self-import`) are hidden; they stay in the registry and in `tool.list`. Stopped Bits' tools stay visible because clients such as llm-bot list tools only when they connect: tool-orchestrator sends no `tools/list_changed`, so hiding them during a deploy left llm-bot with a partial list (74 of 278) until it reconnected.

**Ordering and idempotency**: Delivery is at-least-once and unordered. Each Bit process has a random `instanceId`, and every decision above compares it with `bit_registry`. Handlers always `ack`; failures are logged (`bit_lifecycle.*_handler_failed`) and the registration path remains the fallback.

**MCP auth**: When a Bit has `MCP_AUTH_TOKEN`, `started` carries `mcpAuth: 'bearer'` and the record gets `env.Authorization = 'Bearer ${MCP_AUTH_TOKEN}'`. This is the same variable reference the registration path writes; the token value is never sent.

### Data

| Collection | Key | Written by | Key fields |
|---|---|---|---|
| `bit_registry` | bitName | lifecycle handlers, heartbeat monitor | `instanceId`, `previousInstanceId`, `status` (`active`\|`stopped`\|`degraded`), `startedAt`, `stoppedAt`, `stopReason`, `restartCount`, endpoints; Sprint 71: `heartbeatIntervalMs`, `lastHeartbeatAt`, `lastHeartbeatReceivedAt`, `health`, `uptimeMs`, `toolCount`, `degradedAt`, `degradedReason`, `recoveredAt` |
| `service_registry` | bitName | both paths (merge) | `url`, `status` (`active`\|`inactive`), `env`, `discoverySource` |
| `platform_tool_registry` | tool id | McpClientManager adapter, lifecycle handlers, heartbeat monitor | `status`, `sourceMetadata.mcpServer.name` (origin), `lifecycle` (`deprecatedBy`, `deprecatedAt`, `deprecatedReason`, `instanceId`, `reactivatedAt`; Sprint 71: `degradedBy`, `degradedAt`, `degradedReason`, `recoveredAt`) |
| `tool_execution_metrics` / `tool_metrics_aggregates` | uuid / tool id | ToolGateway via ToolMetricsTracker (Sprint 71) | see [Execution Metrics](#execution-metrics) |

Origin lookups use DocumentStore nested-path filters (`{ field: 'sourceMetadata.mcpServer.name', operator: '==' }`), backed by migration 033's index.

### Observability (log keys)

| Key | Level | Meaning |
|---|---|---|
| `bit_lifecycle.event_published` / `event_publish_failed` | info / warn | Bit side; publish is fail-open, bounded by `BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS` (default 3000) |
| `tool_orchestrator.lifecycle_discovery.enabled` / `.disabled` | info | Subscription state at startup |
| `bit_lifecycle.started_received` / `stopped_received` | info | Event accepted for processing |
| `bit_lifecycle.restart_detected` | info | New instance of a known Bit |
| `bit_lifecycle.tools_deprecated` / `tools_reactivated` | info | Count of tools changed |
| `bit_lifecycle.stale_start_ignored` / `stale_stop_ignored` | warn | Out-of-order delivery handled |
| `bit_lifecycle.skipping_self` | warn | Circular import prevented |

### Enable / Roll Back

1. Apply migrations 033 and 034 to the target database.
2. Set `ENABLE_LIFECYCLE_TOOL_DISCOVERY=true` for tool-orchestrator and redeploy it.
3. Set `ENABLE_BIT_LIFECYCLE_EVENTS=true` for the Bits to include, then redeploy them.
4. Verify: `restart_detected` on a Bit restart, `tools_deprecated` on `docker stop`, `skipping_self` on a tool-orchestrator restart.

**Bits that override `start()`**: `Bit.start()` publishes `started` after `publishRegistration()`. A Bit that overrides `start()` with its own listener and never calls `super.start()` (api-gateway) must call `this.publishLifecycleStarted()` right after `publishRegistration()`. A source-guard test in `src/common/__tests__/base-server-lifecycle-events.test.ts` enforces this for `src/apps`.

**LLM tool names**: llm-bot sends each tool to the model as `mcp_<exposed name>` (sanitized). OpenAI rejects the whole request if any name exceeds 128 characters, so llm-bot's `ToolRegistry` cuts longer names and appends 8 hex characters of a sha256 of the tool id. tool-orchestrator's own 128-character cap does not account for the `mcp_` prefix.

**Verifying "no new self-imports"**: use `importedAt`, not `lastUpdatedAt`. The HealthUpdater rewrites every tool at startup and every `HEALTH_UPDATE_INTERVAL_MS` (default 300000), so `lastUpdatedAt` moves on all rows.

**Rollback**: set both flags to `false` and redeploy. The registration path is unchanged. The migrations are additive and can stay. Tools left `deprecated` by lifecycle handling can be found with `lifecycle.deprecatedBy = 'bit.stopped'`.

### Known Limitations (Sprint 70)

- Crashes publish no `stopped` event. **Addressed in Sprint 71** by heartbeats and the heartbeat monitor ([below](#liveness-degradation-recovery-tool-orchestrator)), when its flags are on.
- A restart reactivates *all* lifecycle-deprecated tools of the Bit, including any the new version no longer exposes. Reactivating on re-import would be more precise.
- Domain tool ids (`mcp:<name>`) are not Bit-qualified; if two Bits expose the same domain tool name, the first registrant owns it.
- Self-imported rows (origin `tool-orchestrator`) are not removed by code; the guard only stops new ones, so existing rows need a manual cleanup. Rows deprecated with any `deprecatedBy` other than `bit.stopped` are not served. On staging the 367 existing rows were first deprecated (`lifecycle.deprecatedBy = 'cleanup.self-import'`), then deleted (backup table `platform_tool_registry_backup_s70_bl014`).

---

## Tool Reliability: Heartbeats, Degradation, Status Enforcement, Events, Metrics

**What**: Sprint 71 extends lifecycle handling to *ungraceful* failures and to execution:
1. Bits publish a periodic heartbeat.
2. tool-orchestrator marks Bits that go silent, and their tools, `degraded`, and restores them when the Bit returns.
3. Execution checks tool status and fails fast when a tool cannot work.
4. Every tool status change is published as an event.
5. Every execution is recorded for per-tool reliability metrics.

**How**: Six feature flags, all default `false`, each independently reversible (below). Liveness is tracked **per Bit** in `bit_registry`, with one write per heartbeat, never per tool.

**Why**: A crashed or `SIGKILL`ed Bit publishes no `stopped`, so its tools stayed `active`, and every call to them spent 3 MCP retries plus a timeout before failing. Future LLM tool selection also needs reliability data.

Design record: `planning/sprint-71-ygjyxw/execution-plan.md` (D1–D10).

### Flags and Settings

| Manifest key | Env var | Default | Read by | Effect |
|---|---|---|---|---|
| `bit.lifecycle.events.enabled` | `ENABLE_BIT_LIFECYCLE_EVENTS` | `false` | every Bit | started/stopped (Sprint 70) **and heartbeats** |
| `tool.lifecycle.discovery.enabled` | `ENABLE_LIFECYCLE_TOOL_DISCOVERY` | `false` | tool-orchestrator | consumes started/stopped/**heartbeat**; records liveness |
| `tool.heartbeat.monitor.enabled` | `ENABLE_TOOL_HEARTBEAT_MONITOR` | `false` | tool-orchestrator | degrades silent Bits (needs the discovery flag) |
| `tool.status.enforcement.enabled` | `ENABLE_TOOL_STATUS_ENFORCEMENT` | `false` | tool-orchestrator | status gate in `ToolGateway.execute` |
| `tool.lifecycle.events.enabled` | `ENABLE_TOOL_LIFECYCLE_EVENTS` | `false` | tool-orchestrator | publishes `internal.tool.*.v1` |
| `tool.execution.metrics.enabled` | `ENABLE_TOOL_EXECUTION_METRICS` | `false` | tool-orchestrator | records execution metrics (needs migration 035) |

| Setting (optional env) | Default | Min | Meaning |
|---|---|---|---|
| `BIT_HEARTBEAT_INTERVAL_MS` | `30000` | 1000 (`0` = off) | Heartbeat period of a Bit |
| `BIT_HEARTBEAT_TIMEOUT_MS` | `90000` | 1000 | Minimum silence before degradation; per-Bit timeout = `max(this, 3 × interval)` |
| `HEARTBEAT_CHECK_INTERVAL_MS` | `60000` | 1000 | Monitor period |
| `TOOL_METRICS_AGGREGATE_INTERVAL_MS` | `60000` | 1000 | Minimum time between two aggregate recomputations of one tool |
| `TOOL_METRICS_RETENTION_DAYS` | `30` | 1 | Raw metric rows older than this are pruned daily |

Invalid values (non-integer, negative, below the minimum) fall back to the default and log `config.numeric_setting.invalid` at warn. Code: `src/common/tool-lifecycle-config.ts`. Like the Sprint 70 flags, **none of these may be listed under `env:` in `architecture.yaml`**, because listed keys are required (a source-guard test enforces it).

### Heartbeats (Bit side)

- **Start**: inside `publishLifecycleStarted()`, so Bits that override `start()` (api-gateway) heartbeat too. Heartbeats start even if publishing `started` failed; tool-orchestrator then promotes the heartbeat (self-healing, below).
- **Payload**: `internal.bit.heartbeat.v1` carries the lifecycle base fields plus:
  - `heartbeatIntervalMs` and `instanceStartedAt`
  - `mcpAuth` (same rule as `started`; never the token)
  - `metadata.uptime`, `metadata.toolCount`
  - `metadata.health`: `healthy` when the readiness check passes or is absent; `degraded` when it returns false; `unhealthy` when it throws or takes longer than the publish timeout
- **correlationId**: `bit-<bit>-<instance>-heartbeat-<seq>`, unique per heartbeat. Redis idempotency keys on topic + correlationId (TTL 300 s), so a repeated id would drop heartbeats and make live Bits look dead.
- **Stop**: `close()` clears the timer and waits for any in-flight publish **before** publishing `stopped`. No heartbeat from a process follows its `stopped`.
- **Message expiry** (BL-018): each heartbeat is published with a per-message TTL of max(300 s, 3 × interval), which is 300 s by default. The NATS stream then holds at most about 10 heartbeats per Bit, instead of keeping every one.
  - The TTL only needs to outlast a tool-orchestrator restart, so each Bit's latest heartbeat is still there when the orchestrator comes back.
  - `started`, `stopped` and every other topic keep the stream's 7-day retention (`max_age`, BL-019).
  - See [Heartbeat message expiry (NATS)](#heartbeat-message-expiry-nats).
- **Robustness**:
  - The timer is `unref()`'d.
  - A tick is skipped while the previous publish is in flight.
  - Each publish is bounded by `BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS`.
  - Failures never throw. They warn on the first failure of a streak and every 10th after.
  - Successful beats log at debug.

### Liveness, Degradation, Recovery (tool-orchestrator)

`internal.bit.heartbeat.v1` (`BitLifecycleCoordinator.handleHeartbeat`, serialized per Bit with started/stopped/monitor):

| Condition | Outcome | Effect |
|---|---|---|
| Malformed (no interval or metadata) | `invalid` | None (warn) |
| From tool-orchestrator itself | `self` | None (debug) |
| Bit unknown, and the heartbeat has `mcpEndpoint` (or `mcpExposure: none`) | `promoted` | Self-healing: runs the `started` path (registry, server record, restart handling), then records liveness |
| Bit unknown, otherwise | `unknown` | None |
| Other instance, strictly newer (`instanceStartedAt` > registered `startedAt`) | `promoted` | `started` path as a restart (reactivation and recovery included) |
| Other instance, older or without `instanceStartedAt` | `stale` | None (old process still shutting down) |
| Registered instance already `stopped` | `stopped` | None (late heartbeat) |
| Not newer than `lastHeartbeatAt` | `out-of-order` | None |
| Current instance | `recorded` | **One** `bit_registry` merge: `lastHeartbeatAt` (event time, clamped to the orchestrator's clock), `lastHeartbeatReceivedAt`, `heartbeatIntervalMs`, `health`, `uptimeMs`, `toolCount` |
| Current instance of a `degraded` Bit | `recovered` | Bit → `active`; exactly its `heartbeat.timeout`-degraded tools → `active` |

**Heartbeat monitor** (`HeartbeatMonitor`, every `HEARTBEAT_CHECK_INTERVAL_MS`):

- **Candidates**: `bit_registry` rows with `status = active` that advertise `heartbeatIntervalMs`. Pre-Sprint-71 Bits are never degraded.
- **Stale**: `now − (lastHeartbeatAt ?? startedAt) > max(BIT_HEARTBEAT_TIMEOUT_MS, 3 × heartbeatIntervalMs)`.
- **Startup grace**: a Bit is evaluated only after the monitor has run for that Bit's full timeout, so an orchestrator restart never mass-degrades Bits.
- **Effect** (`degradeIfSilent`, which re-checks inside the per-Bit queue, so a concurrent heartbeat wins):
  - `bit_registry.status = degraded`, with `degradedAt` and `degradedReason`.
  - The Bit's **active** tools become `degraded`, with `lifecycle.degradedBy = heartbeat.timeout`.
  - Deprecated and disabled tools are never touched.
  - Logs `bit_lifecycle.bit_degraded` at warn.
- **Recovery**: a heartbeat from the same instance, or a restart (`started` from a new instance), restores exactly the tools the monitor degraded.

Detection time after a crash is at most timeout + check interval: 150 s with the defaults.

### Tool Status State Machine

```mermaid
stateDiagram-v2
    [*] --> active: discovered
    active --> degraded: heartbeat.timeout (monitor)
    degraded --> active: bit.heartbeat / bit.started
    active --> deprecated: bit.stopped
    degraded --> deprecated: bit.stopped
    deprecated --> active: bit.started (only deprecatedBy = bit.stopped)
    active --> disabled: admin
    disabled --> active: admin
```

| Status | Marker (`lifecycle.*`) | Set by | Cleared by | Served in `tools/list` |
|---|---|---|---|---|
| `active` | none | discovery, recovery | | yes |
| `degraded` | `degradedBy: heartbeat.timeout`, `degradedAt`, `degradedReason` | heartbeat monitor | heartbeat or restart of the Bit | **yes** |
| `deprecated` | `deprecatedBy: bit.stopped` | Bit `stopped` | restart of the Bit | yes |
| `deprecated` | anything else (e.g. `cleanup.self-import`) | admin or cleanup | admin only | no |
| `disabled` | none | admin | admin only | no |

The TA's `inactive` is `disabled`, and its `removed` is a deleted row (`internal.tool.removed.v1`). The `lifecycle` object is always written **complete** (`modules/lifecycle/tool-status-policy.ts`), because stores merge shallowly. Degraded and Bit-stopped tools stay listed because llm-bot lists tools only on connect; execution reports their state instead.

### Execution Behavior by Status (`ToolGateway.execute`)

The gate runs after RBAC and before routing, so it covers every path: SSE MCP, `/mcp/<namespace>`, REST `POST /v1/tools/:tool`, and compositions (per step).

| Status | Enforcement **on** | Enforcement off |
|---|---|---|
| `active` | Execute | Execute |
| `degraded` | Execute, log `tool_gateway.execute.degraded` (warn); result unmodified | Execute |
| `deprecated` + `bit.stopped` | Fail fast: `ToolUnavailableError` `TOOL_SOURCE_STOPPED`, "Tool '…' is temporarily unavailable: its source service '…' is stopped…" | Execute (MCP call fails after retries) |
| `deprecated` (other) | Fail fast: `TOOL_DEPRECATED` | Execute |
| `disabled` | Fail fast: `TOOL_DISABLED` | Execute |
| Missing | Unchanged: `Tool not found: …` | Unchanged |

Fail-fast makes **no MCP call**. MCP clients receive an `isError` result with the message; REST answers `503` with `{error, tool, code, toolStatus}`. Every lifecycle or monitor transition, and `tool.configure`, invalidates the gateway's 5-minute tool cache, so a status change applies on the next call.

### Tool Lifecycle Events

Published by `ToolEventPublisher` **after** the registry write, one event per tool, fail-open, bounded by `BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS`. **Since Sprint 72 these are InternalEventV2 events on `internal.tool.*.v2`** (`type: tool.<eventType>.v2`, the Sprint 71 body in `payload`, `timestamp` → `ingress.ingressAt`, bus `idempotencyKey` = `payload.eventId`); the plain-JSON v1 topics are no longer published. Topic details: [Topic Catalog → Tool Lifecycle Topics](../reference/topic-catalog.md#tool-lifecycle-topics). Schema: `documentation/schemas/tool-lifecycle-event.v2.json`. Bit authors: [migration guide](tool-lifecycle-migration.md).

| Transition | Topic | `trigger` | `correlationId` |
|---|---|---|---|
| Discovery creates a **new** row | `internal.tool.registered.v2` | `discovery` | `tool-registered-<eventId>` |
| Import creates a row (Sprint 72) | `internal.tool.registered.v2` | `import` | the import request |
| active → degraded | `internal.tool.updated.v2` (`changes: status`) | `heartbeat.timeout` / `external.unreachable` | `heartbeat-timeout-…` / `external.unreachable-<server>-<ms>` |
| degraded → active | `internal.tool.updated.v2` | `bit.heartbeat` / `bit.started` / `external.recovered` | triggering event |
| deprecated → active | `internal.tool.updated.v2` | `bit.started` | `bit-<bit>-<instance>-started` |
| External tool's description, schema or roles changed (Sprint 72) | `internal.tool.updated.v2` (`changes: description|inputSchema|rbac.userRoles.required`) | `import` / `discovery` | the import request |
| active/degraded → deprecated | `internal.tool.deprecated.v2` | `bit.stopped` | `bit-<bit>-<instance>-stopped` |
| Row deleted (admin, dedupe, legacy id migration, import refresh/removal) | `internal.tool.removed.v2` | `admin` / `dedupe` / `discovery` / `import` | `tool-removed-<eventId>` or the import request |

Not emitted: re-discovery of an unchanged tool; composition re-registration at boot; Bit tools' schema or description changes (Bit re-discovery doesn't persist them).

### Execution Metrics

**Raw rows** (`tool_execution_metrics`, migration 035): one per `execute` outcome whose tool exists. Recorded fire-and-forget; recording never delays or changes a result.

| Field | Notes |
|---|---|
| `toolId`, `toolStatus`, `origin` | Status at execution time |
| `outcome` | `success` \| `error` (thrown, or a result with `isError`) \| `denied` (RBAC, unknown model) \| `unavailable` (status gate) |
| `success`, `latencyMs`, `timestamp` | |
| `errorType` | `tool_unavailable`, `tool_error`, `permission_denied`, `timeout`, `network`, `schema_validation`, `not_found`, `unknown` |
| `errorMessage` | Truncated to 500 characters |
| `metadata` | `userId`, `correlationId`, `modelId`. **No tool arguments or results are stored** |

**Aggregates** (`tool_metrics_aggregates`, id = toolId):

- **Contents**:
  - `current`: the 1-hour window, with counts, `errorRate`, `avgLatencyMs` and `p50`/`p95`/`p99LatencyMs`.
  - `historic`: 7 UTC daily buckets, oldest first.
  - `errorBreakdown` (7 days), `sampleSize`, `truncated`, `lastUpdated`.
- **errorRate** = `(error + unavailable) / (success + error + unavailable)`. Denials are counted (`deniedCount`) but excluded. Latency statistics use executions that actually ran (success and error). Percentiles are nearest-rank.
- **Recomputation**: not per execution. A tool with new rows is recomputed at most once per `TOOL_METRICS_AGGREGATE_INTERVAL_MS`, and on read when stale.
- **Retention**: rows older than `TOOL_METRICS_RETENTION_DAYS` are deleted daily, in pages of 500.

**Querying**: use the platform-only `tool.metrics` admin tool on tool-orchestrator.

```jsonc
// One tool (aggregate refreshed when stale; unknown tool -> "aggregate": null)
{ "toolId": "mcp:get_current_time" }
// Ranking: worst error rate in the current hour among tools with >= 10 executions (defaults)
{}
// Slowest tools by p95, top 5
{ "sortBy": "p95LatencyMs", "limit": 5, "minExecutions": 20 }
```

From code: `ToolMetricsTracker.getAggregate(toolId)`, `getCurrentErrorRate(toolId)`, `getHistoricErrorRates(toolId)`. Read-only SQL, for example the last hour's failures by type:

```sql
SELECT data->>'toolId' AS tool, data->>'errorType' AS type, count(*)
FROM tool_execution_metrics
WHERE (data->>'timestamp')::timestamp > now() - interval '1 hour' AND data->>'success' = 'false'
GROUP BY 1, 2 ORDER BY 3 DESC;
```

Sort numeric metrics in application code. The DocumentStore's `orderBy` compares `data->>'field'` as **text**, so `'1000'` sorts before `'200'`.

### Observability (Sprint 71 log keys)

| Key | Level | Meaning |
|---|---|---|
| `bit_lifecycle.heartbeat_started` | info | Bit: heartbeat timer running (`intervalMs`) |
| `bit_lifecycle.event_published` (eventType heartbeat) | debug | Bit: heartbeat sent |
| `bit_lifecycle.heartbeat_recorded` | debug | Orchestrator: liveness written (`durationMs` for p95) |
| `bit_lifecycle.heartbeat_ignored` | debug | `why`: self, unknown, stale, stopped, out-of-order |
| `bit_lifecycle.heartbeat_promoted` | info | Lost `started` healed (`why`: unknown-bit, newer-instance) |
| `bit_lifecycle.bit_degraded` | warn | Monitor degraded a Bit (`silenceMs`, `timeoutMs`, `degradedTools`) |
| `bit_lifecycle.bit_recovered` / `tools_recovered` | info | Degraded Bit back |
| `heartbeat_monitor.started` / `check_complete` | info / debug | Monitor state, per-check summary |
| `tool_gateway.execute.degraded` | warn | A degraded tool was executed |
| `tool_events.publish_failed` | warn | Tool event not sent (transition unaffected) |
| `tool_metrics.record_failed` / `aggregate_failed` / `pruned` | warn / warn / info | Metrics pipeline |
| `nats.stream.msg_ttl_enabled` | info | Bit: turned on per-message TTL for the `BITBRAT` stream (once per stream) |
| `nats.stream.msg_ttl_unavailable` | warn, then debug | Bit: the server can't expire messages (NATS older than 2.11, or an error), so heartbeats are kept like other messages. Retried every 60 s |
| `nats.stream.msg_ttl_lost` | warn | Bit: the stream stopped accepting TTLs (for example it was re-created); TTL turned on again and the message resent |
| `nats.stream.max_age_updated` | info | Bit: set the stream's `max_age` to 7 days (or `NATS_STREAM_MAX_AGE_SECONDS`) at startup; `fromSeconds`, `toSeconds` |
| `nats.stream.max_age_invalid` | warn | Bit: `NATS_STREAM_MAX_AGE_SECONDS` is not a whole number from 120 to 31536000; 7 days used |

### Heartbeat message expiry (NATS)

The NATS driver (`src/services/message-bus/nats-driver.ts`) publishes to a single JetStream stream, `BITBRAT`, which captures `<BUS_PREFIX>>`. Every message on it is kept 7 days (`max_age`, BL-019; see [NATS technical architecture §1.1](../architecture/nats-technical-architecture.md#11-infrastructure-configuration)).

Heartbeats are about 55k messages a day on staging, so 7 days would still mean about 385k of them. They expire on their own after a few minutes instead:

| Step | What happens |
|---|---|
| Publish | `publishJson(data, attrs, { ttlSeconds })` (`PublishOptions` in `src/services/message-bus/index.ts`). Only heartbeats pass it. |
| First TTL publish in a process | If `allow_msg_ttl` is off, the driver turns it on with `streams.update`, which changes no other setting. Concurrent publishes share one attempt. |
| Each heartbeat | Carries the `Nats-TTL: <n>s` header. The server deletes it after `n` seconds; a consumer that has not read it yet just skips it. |
| Server older than 2.11 | It accepts the update but ignores the field. The driver detects this and publishes without the header, never failing the publish. It warns once and retries every 60 s. |
| Stream re-created | A `Nats-TTL` publish fails with API error 10166. The driver turns TTL on again and resends once. |
| Pub/Sub, noop | The option is ignored. |

- **Irreversible**: once `allow_msg_ttl` is on, the server refuses to turn it off ("message TTL status can not be disabled"). It also records `_nats.req.level: 1` on the stream, so a NATS server older than 2.11 must not reopen that stream. The checked-in compose files use `nats:2-alpine`; staging runs 2.15.3.
- **Check**: `nats stream info BITBRAT` shows `Allows Per-Message TTL: true`. With `nats stream subjects BITBRAT`, `<prefix>.internal.bit.heartbeat.v1` should stay at about 10 × the number of Bits.
- **Real-server check**: `planning/sprint-71-ygjyxw/verify-nats-message-ttl.js`. Run it against a throwaway localhost server only, because it re-creates the stream.
- **Rest of the stream**: every other subject (ingress, DLQ, snapshots: about 22k messages a day on staging) is kept 7 days through the stream's `max_age` (BL-019). Before Sprint 71 the stream had no limit.

### Enable / Roll Back (Sprint 71)

1. Apply `migrations/035-create-tool-execution-metrics.sql`; this is needed only for metrics.
2. Heartbeats flow wherever `ENABLE_BIT_LIFECYCLE_EVENTS=true` and `ENABLE_LIFECYCLE_TOOL_DISCOVERY=true`. Observe `lastHeartbeatAt` in `bit_registry` for a few intervals.
3. `ENABLE_TOOL_HEARTBEAT_MONITOR=true`. Verify zero `bit_degraded` over a healthy window, then `docker kill` one Bit and expect degradation within 150 s.
4. `ENABLE_TOOL_STATUS_ENFORCEMENT=true`, `ENABLE_TOOL_LIFECYCLE_EVENTS=true`, `ENABLE_TOOL_EXECUTION_METRICS=true`, in any order.

**Rollback**: set the affected flags to `false` and redeploy. Turn the **monitor off before** turning `ENABLE_BIT_LIFECYCLE_EVENTS` off on Bits: Bits that stop heartbeating while the monitor runs are degraded. Degraded tools still execute; they return to `active` on their Bit's next heartbeat or restart. To reset them immediately:

```sql
UPDATE platform_tool_registry
   SET data = data || jsonb_build_object('status', 'active',
         'lifecycle', COALESCE(data->'lifecycle', '{}'::jsonb) - 'degradedBy' - 'degradedAt' - 'degradedReason'),
       updated_at = NOW()
 WHERE data->>'status' = 'degraded' AND data#>>'{lifecycle,degradedBy}' = 'heartbeat.timeout';
UPDATE bit_registry SET data = data || '{"status":"active"}'::jsonb, updated_at = NOW() WHERE data->>'status' = 'degraded';
```

Migration 035's tables are inert when metrics are off. They can stay, or be dropped (see the migration header).

### Known Limitations (Sprint 71)

- **Message volume**: about 2 heartbeats per Bit per minute. Heartbeats expire after their TTL on NATS 2.11+ ([above](#heartbeat-message-expiry-nats)). On an older server they are kept like every other message (7 days), and `nats.stream.msg_ttl_unavailable` is logged.
- **Single replica**: per-Bit serialization (`runExclusive`) is per process, as in Sprint 70. The "strictly newer instance" rule assumes one live instance per Bit.
- **Clock skew**: liveness uses each Bit's event time, clamped to the orchestrator's clock, so hosts must be NTP-synced. `lastHeartbeatReceivedAt` helps diagnose lag and skew.
- **Stale ranking inputs**: `tool_metrics_aggregates.current` is only as fresh as the last recomputation. Idle tools keep their last window until read. `tool.metrics` refreshes the tools it returns.
- **No consumers yet** (Sprint 71): llm-bot consumed neither tool events nor `tools/list_changed`. **Sprint 72**: with tool lifecycle events on, llm-bot re-lists tools on `internal.tool.{registered,updated,removed}.v2` (debounced 5 s).
- **No schema-change detection**: re-discovery doesn't persist schema or description changes, so no `updated` events are sent for them.
- **Fixed limit (unchanged)**: domain tool ids (`mcp:<name>`) are not Bit-qualified. If two Bits expose the same name, the first registrant owns it.

---

## External MCP Import (Sprint 72)

Third-party (non-Bit) MCP servers are imported through the event flow: a client (`brat tool import`, dev MCP `mcp.import`) sends `mcp.import.requested.v1` through api-gateway, event-router's `mcp-import-request` rule routes it to tool-orchestrator on `internal.mcp.import.requested.v1`, and the import handler answers with `mcp.import.completed.v1` / `.failed.v1`. User guide: [External MCP Server Import](external-mcp-import.md).

| Component | File | Role |
|-----------|------|------|
| Import handler | `modules/import/mcp-import-handler.ts` | Guard, expiry, `mcp:import` authorization on `ingress.principal`, dedupe, per-server queue, policy, connect + discover, rows, record, outcome event (`next()` + notification), re-import refresh and removal |
| Import policy | `modules/import/import-policy.ts` | Transport, `ext-` names, credentials by `EXTERNAL_MCP_*` reference, network (allowlist, always-denied addresses, DNS), per-tool validation and caps |
| Connect guard | `modules/import/connect-guard.ts` | The network check before **every** connect to an external server, including platform hosts and their addresses |
| External rows | `modules/import/external-tool-rows.ts` | D5 identity (`mcp:<server>/<tool>`, `<server>.<tool>`, namespace `external/<server>`; Sprint 381), never another origin's rows |
| Liveness probe | `modules/import/external-server-probe.ts` | MCP ping per interval; `degraded (external.unreachable)` after N failures; exact recovery |
| Client support | `src/common/mcp/client-manager.ts` | `kind: 'external'`, no-redirect fetch, lenient `tools/list`, `connectAndDiscover` (one-shot, classified errors) |

**Execution**: imported tools run through `ToolGateway.execute` like other MCP tools (status gate, metrics with origin `<server>`, retries). The call uses the tool's name on the external server and sends no internal `_meta` (user ids, roles, correlation and session ids stay inside the platform).

**Restart**: `service_registry` records with `kind: 'external'` reconnect through the RegistryWatcher with the stored `toolFilter` (exactly the imported names) and pass the connect guard again.

**Log keys**: `mcp_import.received`, `mcp_import.completed`, `mcp_import.failed`, `mcp_import.rolled_back`, `mcp_import.duplicate_ignored`, `mcp.client_manager.external_target_denied`, `mcp.client_manager.connect_and_discover_failed`, `external_probe.unreachable`, `external_probe.degraded`, `external_probe.recovered`.

---

## MCP Endpoints: Root and Namespaces (Sprint 73)

tool-orchestrator serves registry tools to MCP clients (Streamable HTTP, stateless: a new server per request, no server-to-client stream) on two kinds of endpoint.

| Endpoint | Tools | Cap | Auth |
|----------|-------|-----|------|
| `/mcp` | Servable tools, first `MCP_MAX_TOOLS_LIST` of them (default 200) in the order admin → domain → platform (Sprint 75) | `MCP_MAX_TOOLS_LIST`; tool-orchestrator's own tools are outside the cap | `MCP_AUTH_TOKEN` when set |
| `/mcp/<namespace>` | Servable tools with a namespace equal to `<namespace>` or below it (`/mcp/platform` includes `platform/admin`) | None | `MCP_AUTH_TOKEN` when set (Sprint 73) |

- A request must carry the token as `Authorization: Bearer <token>`, `x-mcp-token` or `?token=`; otherwise 401.
- `<namespace>` must match `^[a-z0-9\-\/]+$`, otherwise 400. A namespace with no tools answers `tools/list` with an empty list.
- A tool has the same name on every endpoint, and the name never depends on its namespaces (Sprint 381; [name rules](#advertised-names-_meta-and-the-explanation-read-sprint-75) below). Which tools are in which namespace is set by `toolNamespaces` in architecture.yaml: see [Tool Namespaces](./tool-namespaces.md).
- `GET` answers 405 (no server-to-client stream); clients handle this.
- **Before Sprint 73** the namespace endpoints answered every request with 500 `MCP request handler not available` (the route called a handler that did not exist) and had no auth check. Sprint 73 serves them through the same SDK handler as `/mcp` (`createMcpHandler` + `toNodeHandler`) and applies the same `MCP_AUTH_TOKEN` check (`Bit.mcpAuthMiddleware`).
- Client: llm-bot connects to one endpoint per entry in `TOOL_ORCHESTRATOR_NAMESPACES` ([llm-bot tool provider connections](../services/llm-bot.md#tool-provider-connections)).
- **Large namespaces (Sprint 74)**: a namespace endpoint has no cap. When it serves more than [`MCP_NAMESPACE_TOOL_COUNT_WARN`](../reference/environment-variables.md#mcp_namespace_tool_count_warn) tools (default 100; `0` = off), tool-orchestrator logs `mcp_server.namespace_tool_count_above_threshold` (warn), at most once per namespace every 10 minutes. No tool is dropped or reordered.
- **Root order and cap (Sprint 75)**: root lists registry tools in three groups, by canonical name: **admin** (`tool.*`, `model.*`, `composition.*`), then **domain** (everything else, including a tool with no canonical name), then **platform** (`bit` and `bit.*`, the control plane every Bit registers). Inside a group the order is ascending by registry ID (plain character comparison, independent of the registry cache's order). The first `MCP_MAX_TOOLS_LIST` tools are advertised; the rest are left out with the reason `over-cap`. Before Sprint 75 the order was admin, platform, domain, and admin and platform tools were never dropped, so a registry with more admin and platform tools than the cap served no domain tool on root. Per-Bit control-plane tools stay reachable on that Bit's namespace endpoint (`/mcp/<bit namespace>`). tool-orchestrator's own tools (`bit.*`, `tool.*`, `model.*`) are added after the registry tools and are not counted in the cap.
- **Namespace validity (Sprint 75)**: a registry row's namespaces are made valid when the row is written (`ToolRegistry.registerTool`, `updateTool` and `importFromBit`): lower-case, each run of characters outside `a-z0-9-` becomes `-` (`Tavily Web Search` gives `tavily-web-search`), empty segments and duplicates are dropped, and a list with nothing usable in it is refused. Rows written earlier can still hold a name as it was written, which advertises as `Tavily Web Search.<name>` and cannot be reached on a namespace endpoint. `migrations/036-normalize-tool-namespaces.sql` rewrites them: apply it by hand (deploys never apply migrations), first with `psql -v ON_ERROR_STOP=1 -v dry_run=1 -f migrations/036-normalize-tool-namespaces.sql`, which lists the rows it would change and rolls back. It backs up what it changes (`platform_tool_registry_backup_036`, `platform_tool_namespaces_backup_036`), leaves a row whose list would become empty alone and lists it as `UNUSABLE`, and a second run changes nothing. tool-orchestrator refreshes its registry cache every 60 seconds, so the change shows within a minute without a restart.
- **Own-tool rows (Sprint 75)**: each tool tool-orchestrator registers itself (`bit.*`, `tool.*`, `model.*`, `composition.*`) has a registry row `internal:tool-orchestrator/<name>` (source `internal`, namespaces from `toolNamespaces` (Sprint 381: `admin/*` for functional tools, `fleet/tool-orchestrator` for `bit.*`), `sourceMetadata.bit` = `{ name: 'tool-orchestrator', version }`, default rbac/config/health, `inputSchema` = zod 4 `z.toJSONSchema(schema, { io: 'input' })`, the document a client receives from `tools/list`). Startup writes them through the document store, not `ToolRegistry.registerTool` (the sync owns these rows and refreshes them in place), after the tools are registered and before the first cache load: new rows are created (and `internal.tool.registered.v2` goes out for those only), existing rows get only the fields the code determines refreshed (description, input schema, version) and keep their `status`, `rbac`, `config`, `health` and `tags`, rows of tools that no longer exist are deleted. A failure is logged (`tool_orchestrator.own_tool_rows.sync_failed`, `...synced_with_skips`) and leaves root as it was. **Root** serves the own tools by their own names after the registry tools, outside the cap (Sprint 381: `bit.*` as `tool-orchestrator.bit.*`, `derivation: qualified`; the rest bare, `derivation: bare`), names each one's row in `_meta`, does not also advertise the rows, and it serves an own tool whatever its row's status says (it always has). **`/mcp/tool-orchestrator`** serves the rows under the same names as root and a call through it (or `POST /v1/tools/internal:tool-orchestrator/<name>`, which also needs a registered `X-Model-ID`) runs the tool's handler through the gateway (`ToolGateway.registerInternalTool`), after RBAC and the status gate, with the arguments parsed by the tool's schema as on root. The heartbeat monitor and the Bit lifecycle coordinator select rows by `sourceMetadata.mcpServer.name`, which these rows do not have, so they never change them. `tool.list` and `composition.list_tools` now include these rows. Tests: `modules/registry/own-tool-rows.test.ts`, `__tests__/mcp-own-tool-rows.test.ts` (real SDK client over HTTP).
- **When the cap leaves tools out** root logs `mcp_server.root_cap_applied` (warn) with `servable`, `advertised`, `omitted`, `omittedByGroup` (`admin`, `domain`, `platform`), `cap`, `setting` and `repeatsAfterMs`, at most once every 10 minutes (the list is built on every request). `omitted` counts the tools the cap left out; a duplicate or invalid name is a different omission and is not counted. A `MCP_MAX_TOOLS_LIST` that is not a number, or is negative, selects no registry tool at all (only the own tools are served), and the same warning shows `cap` as not a number. `tool.explain` and the tool workbench show the same decision (`over-cap`).
- Test: `src/apps/tool-orchestrator-service/__tests__/mcp-namespace-endpoints.test.ts` (real SDK client over HTTP).

### Advertised Names, `_meta` and the Explanation Read (Sprint 75)

One builder (`src/apps/tool-orchestrator-service/modules/advertisement/advertisement-builder.ts`) decides what root and every namespace endpoint advertise; the serving paths and the explanation read both use it, so they cannot disagree.

**Name rules** (Sprint 381, [technical-architecture.md §5.1](../../planning/sprint-381-td8yje/technical-architecture.md)). A name never depends on the tool's namespaces, so a tool has the same name on root and on every namespace endpoint, and adding or removing a namespace never renames it. In the endpoint's order, the first tool to take a name keeps it:

| Rule | Name | `derivation` |
|---|---|---|
| `bit.*` (control plane) | `<origin service>.<canonicalName>`, e.g. `utility.bit.health` (origin: `sourceMetadata.mcpServer.name`, or `bit.name` for internal rows) | `qualified` |
| registry `advertisedName` set (external tools mapped with `as:` in `toolNamespaces`) | that name, e.g. `web.search` | `override` |
| any other tool | `<canonicalName>` | `canonical` |
| guard: over 128 characters | cut to 120 characters + `_` + a hash of the tool ID | `truncated` |
| own tools on root | by their own names after the registry tools, outside the cap; `bit.*` qualified as `tool-orchestrator.bit.*` | `bare` / `qualified` |

`ToolRegistry.registerTool` refuses a row whose advertised name another row already has (`tool_registry.name_collision`, error; the row is not written), so names stay unique without a qualifier.

A tool is **omitted** (not an error, nothing is renamed) when it has no canonical name (`missing-canonical-name`), its name has characters outside `A-Z a-z 0-9 _ - . /` (`invalid-name`), an earlier tool already took the name (`duplicate-name`; an own tool loses to a registry tool), or root's cap left it out (`over-cap`).

**`_meta` on `tools/list`**: every advertised registry tool (root and namespace endpoints) carries its registry identity (illustrative values):

```json
{ "name": "web.search", "_meta": { "bitbrat.ai/registry": { "toolId": "mcp:tavily-search", "derivation": "override" } } }
```

Clients may ignore it. admin-ui uses it to know that two differently spelled names are one tool; a name without it is shown as unresolved, never matched by spelling (`src/common/mcp/registry-meta.ts`). On staging after the Sprint 75 deploy all 289 root tools carried it.

**`tool.explain`** (own tool, read-only, no roles): why a registry tool is or is not advertised on an endpoint.

| Input | Value |
|---|---|
| `toolId` | Registry ID, e.g. `mcp:counter.get` |
| `endpoint` | `root` or `ns:<namespace-path>` |

Answer: `{ toolId, endpoint, outcome: 'advertised' | 'omitted', advertisedName?, derivation?, reason?, detail?: { status?, namespaces?, cap?, servable? }, evaluatedAt }`. Reasons: `not-found`, `status-not-servable`, `not-in-namespace`, `over-cap`, `duplicate-name`, `missing-canonical-name`, `invalid-name`. The cap it uses is `MCP_MAX_TOOLS_LIST`, as on root. admin-ui's "Why absent here?" and the dev MCP `tools.explain` read it ([Tool Workbench](./tool-workbench.md)).

Tests: `modules/advertisement/__tests__/` (builder, explanation), `__tests__/mcp-registry-identity.test.ts` (`_meta`) and `__tests__/mcp-advertisement-explain.test.ts` (both over a real SDK client).

### Which Arguments Arrived (log field `toolArgsKeys`)

Every `tools/call` logs the **names** of the arguments it received, at debug level, in the field `toolArgsKeys` (an array; `[]` for a call without arguments). Argument values are never logged. Use the field to tell "the client sent no arguments" from "the arguments were lost on the way" (the Sprint 71 and Sprint 73 defects).

| Path | Log event | Tool field | Since |
|------|-----------|------------|-------|
| `/mcp`, registry tool | `mcp_server.tool_call.raw_params` | `toolId` | Sprint 65 |
| `/mcp/<namespace>`, registry tool | `mcp_server.tool_execution_via_namespace_endpoint` | `toolId` | Sprint 74 |
| `/mcp`, tool-orchestrator's own tool (`bit.*`, admin) | `mcp_server.tool_handler_invoked` | `toolName` | Sprint 74 |

- All three events carry the request's `correlationId` (Sprint 74), so the arguments of one chat message can be found: `{service="tool-orchestrator"} |= "<correlationId>" |= "toolArgsKeys"`.
- The two newer events also keep `hasArgs` (boolean), so queries written before Sprint 74 still work.
- The events are debug level: set the level first (`brat fleet log tool-orchestrator --level debug`).
- Check after a deploy: `node tools/staging-check/tool-args-check.js --context staging --verify-logs` sends a chat that needs a tool argument and reads these events for its correlationId ([Staging Validation: Tool-Argument Check](./dev-mcp-messaging.md#staging-validation-tool-argument-check)).

---

## Execution Types

### 1. MCP Tool Execution

**Description**: Calls external tools via Model Context Protocol servers

**Flow**:
```typescript
User Request
  → ToolGateway.execute(toolId, args, context)
  → Validate RBAC (user roles + model tier)
  → MCP Client Manager.callTool()
  → Retry on transient errors (3 attempts, exponential backoff)
  → Transform result to ToolResult
  → Log event to Loki
  → Return result
```

**Example**:
```typescript
const result = await toolGateway.execute(
  'filesystem_read_file',  // MCP tool from filesystem server
  { path: '/tmp/data.json' },
  {
    userId: 'user-123',
    userRoles: ['user'],
    modelId: 'gpt-4',
    sessionId: 'session-456',
    correlationId: 'req-789'
  }
);
```

**Configuration** (tool-registry):
```typescript
{
  id: 'filesystem_read_file',
  source: 'mcp',
  sourceMetadata: {
    mcpServer: { name: 'filesystem', version: '1.0.0' }
  },
  config: {
    timeoutMs: 30000,          // 30 second timeout
    retryPolicy: {
      maxAttempts: 3,          // Retry up to 3 times
      backoffMs: 1000          // Start with 1s, then 2s, 4s
    }
  },
  rbac: {
    userRoles: { required: ['user'], denied: [] },
    modelTiers: { allowed: ['basic', 'premium'], denied: [] }
  }
}
```

**Timeout Enforcement**:
- Uses `AbortController` to enforce timeout
- Aborts MCP call if exceeds `timeoutMs`
- Timeout errors are **transient** (will retry)

---

### 2. Internal Tool Execution

**Description**: Executes platform-native functions without external calls

**Flow**:
```typescript
User Request
  → ToolGateway.execute(toolId, args, context)
  → Validate RBAC
  → Look up handler in internal tools registry
  → Execute handler function (synchronous)
  → Log event to Loki
  → Return result
```

**Example**:
```typescript
const result = await toolGateway.execute(
  'internal:tool-orchestrator/composition.stats',  // Internal tool
  {},
  context
);
```

**Which tools are internal**: the tools tool-orchestrator registers itself (`tool.*`, `model.*`, `composition.*`, `bit.*`), under the row ID `internal:tool-orchestrator/<name>`. There are no others: `agent.sendProgressUpdate` was a built-in stub that delivered nothing until Sprint 384, and is now a tool of the utility Bit ([reference](../reference/platform-internal-tools.md)).

**Performance**: Internal tools are **extremely fast** (< 1ms P95 latency) because they don't involve external calls.

---

### 3. Composition Execution

**Description**: Multi-step workflows that execute multiple tools in sequence, parallel, or conditional patterns

**Strategies**:
- **Sequential**: Execute tools one after another (step 1 → step 2 → step 3)
- **Parallel**: Execute all tools concurrently (step 1, 2, 3 simultaneously)
- **Conditional**: Execute based on previous step results (if/else logic)

**Sequential Flow**:
```typescript
User Request
  → ToolGateway.execute(compositionId, args, context)
  → Validate RBAC for ALL constituent tools (per-step validation)
  → For each step:
      → Execute tool (recurse to ToolGateway.execute)
      → Check for errors
      → If error: stop execution, return error with step context
      → If success: continue to next step
  → Aggregate results
  → Log composition event
  → Return combined result
```

**Parallel Flow**:
```typescript
User Request
  → ToolGateway.execute(compositionId, args, context)
  → Validate RBAC for ALL constituent tools
  → Promise.allSettled([
      toolGateway.execute(step1),
      toolGateway.execute(step2),
      toolGateway.execute(step3)
    ])
  → Collect results (both successes and failures)
  → If ANY failures: Return error with failure details
  → If ALL successes: Aggregate results
  → Log composition event
  → Return combined result
```

**Example - Sequential Composition**:
```typescript
// Composition definition in tool registry
{
  id: 'analyze-and-respond',
  source: 'composition',
  sourceMetadata: {
    composition: {
      strategy: 'sequential',
      steps: [
        { toolId: 'query-analyzer', description: 'Analyze user intent' },
        { toolId: 'llm-inference', description: 'Generate response' },
        { toolId: 'sentiment-check', description: 'Validate tone' }
      ]
    }
  }
}

// Execution
const result = await toolGateway.execute(
  'analyze-and-respond',
  { query: 'What is the weather?' },
  context
);
```

**Per-Step RBAC** (Security-Critical):
```typescript
// BEFORE executing composition, validate ALL constituent tools
for (const step of composition.steps) {
  const rbacResult = await validateToolAccess(
    step.toolId,
    context.userId,
    context.modelId,  // ← Uses invoking model, NOT step-specific model
    context.userRoles
  );

  if (!rbacResult.allowed) {
    throw new Error(`Composition denied: ${step.toolId} not allowed for ${context.modelId}`);
  }
}
```

**Why Per-Step RBAC Matters**:
- Prevents **privilege escalation** via composition
- Example attack: Basic tier model invokes composition containing premium-only tools
- Per-step validation ensures invoking model has permission for EVERY tool in composition
- Fail-fast: Composition rejected before ANY execution if ANY step is denied

---

## Retry Logic

### Transient Error Detection

The retry logic distinguishes between **transient** (temporary, retry-worthy) and **non-transient** (permanent, fail-fast) errors.

**Transient Errors** (Will Retry):
```typescript
- Network errors: ECONNREFUSED, ECONNRESET, ETIMEDOUT, ENOTFOUND, ENETUNREACH
- Timeout errors: 'timeout', 'timed out', 'aborted'
- Server errors: HTTP 503, 502, 504, 'server error', 'internal server error'
```

**Non-Transient Errors** (Immediate Failure):
```typescript
- RBAC denials: 'Access denied', 'Permission denied'
- Validation errors: 'Invalid input', 'Schema validation failed'
- Client errors: HTTP 400, 401, 403, 404
- Logic errors: 'Tool not found', 'Invalid arguments'
```

### Exponential Backoff

**Formula**: `backoffMs = 2^(attempt - 1) × baseBackoffMs`

**Example** (baseBackoffMs = 1000):
```
Attempt 1: Execute immediately
  ↓ FAIL (network error)
Attempt 2: Wait 1s (2^0 × 1000ms), then retry
  ↓ FAIL (network error)
Attempt 3: Wait 2s (2^1 × 1000ms), then retry
  ↓ FAIL (network error)
Max attempts exceeded → Final failure
```

### Retry Flow

```typescript
async executeWithRetry(fn, retryPolicy, context) {
  const maxAttempts = retryPolicy.maxAttempts || 3;
  const baseBackoffMs = retryPolicy.backoffMs || 1000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await fn();
      if (attempt > 1) {
        logger.info('retry.success', { attempt, toolId: context.toolId });
      }
      return result;  // Success!
    } catch (error) {
      const isTransient = isTransientError(error);

      logger.warn('retry.attempt_failed', {
        attempt,
        maxAttempts,
        isTransient,
        error: error.message,
        toolId: context.toolId
      });

      // Fail-fast for non-transient errors
      if (!isTransient) {
        logger.error('retry.non_transient_error', {
          attempt,
          error: error.message,
          toolId: context.toolId
        });
        throw error;
      }

      // Max attempts exceeded
      if (attempt >= maxAttempts) {
        logger.error('retry.max_attempts_exceeded', {
          attempts: attempt,
          error: error.message,
          toolId: context.toolId
        });
        throw error;
      }

      // Exponential backoff
      const backoffMs = Math.pow(2, attempt - 1) * baseBackoffMs;
      logger.debug('retry.backoff', {
        attempt,
        backoffMs,
        nextAttempt: attempt + 1,
        toolId: context.toolId
      });

      await new Promise(resolve => setTimeout(resolve, backoffMs));
    }
  }
}
```

### Configuration

**Per-Tool Retry Policy** (tool-registry):
```typescript
{
  id: 'external-api-tool',
  config: {
    retryPolicy: {
      maxAttempts: 5,     // Retry up to 5 times
      backoffMs: 2000     // Start with 2s: 2s, 4s, 8s, 16s
    }
  }
}
```

**Default Retry Policy** (if not specified):
```typescript
{
  maxAttempts: 3,
  backoffMs: 1000
}
```

---

## Graceful Degradation

### Sequential Execution

**Fail-Fast Behavior**: If ANY step fails, composition stops immediately and returns error with context.

```typescript
async executeSequential(toolIds, args, context) {
  const results = [];

  for (let stepIndex = 0; stepIndex < toolIds.length; stepIndex++) {
    const toolId = toolIds[stepIndex];

    try {
      logger.debug('execute_sequential.step_start', {
        toolId,
        stepIndex: stepIndex + 1,
        totalSteps: toolIds.length
      });

      const result = await this.execute(toolId, args, context);
      results.push(result);

      logger.debug('execute_sequential.step_success', {
        toolId,
        stepIndex: stepIndex + 1
      });
    } catch (error) {
      // FAIL-FAST: Stop execution on first error
      logger.error('execute_sequential.step_failed', {
        toolId,
        stepIndex: stepIndex + 1,
        totalSteps: toolIds.length,
        error: error.message,
        completedSteps: stepIndex  // How many steps succeeded before failure
      });

      return {
        content: [{
          type: 'text',
          text: `Sequential composition failed at step ${stepIndex + 1}/${toolIds.length} (tool: ${toolId}): ${error.message}`
        }],
        isError: true
      };
    }
  }

  logger.info('execute_sequential.all_steps_complete', {
    totalSteps: toolIds.length
  });

  return {
    content: results.flatMap(r => r.content),
    isError: results.some(r => r.isError)
  };
}
```

**Error Message Clarity**:
```
Sequential composition failed at step 2/3 (tool: llm-inference): Network timeout

Interpretation:
- Total steps: 3
- Failed step: 2
- Failed tool: llm-inference
- Completed steps: 1 (query-analyzer succeeded)
- Remaining steps: NOT executed (sentiment-check skipped)
```

---

### Parallel Execution

**Partial Success Handling**: Execute ALL tools, collect results, report partial failures.

```typescript
async executeParallel(toolIds, args, context) {
  logger.debug('execute_parallel.start', {
    toolIds,
    totalSteps: toolIds.length
  });

  // Execute all tools concurrently (don't stop on first failure)
  const settledResults = await Promise.allSettled(
    toolIds.map((toolId, index) =>
      this.execute(toolId, args, context).then(
        result => {
          logger.debug('execute_parallel.step_success', {
            toolId,
            stepIndex: index + 1
          });
          return { toolId, result };
        },
        error => {
          logger.error('execute_parallel.step_failed', {
            toolId,
            stepIndex: index + 1,
            error: error.message
          });
          throw error;
        }
      )
    )
  );

  // Separate successes and failures
  const successes = [];
  const failures = [];

  settledResults.forEach((settled, index) => {
    if (settled.status === 'fulfilled') {
      successes.push(settled.value.result);
    } else {
      failures.push({
        toolId: toolIds[index],
        error: settled.reason?.message || String(settled.reason)
      });
    }
  });

  logger.info('execute_parallel.complete', {
    totalSteps: toolIds.length,
    successes: successes.length,
    failures: failures.length
  });

  // If ANY failures, return error with details
  if (failures.length > 0) {
    const failureDetails = failures.map(f => `- ${f.toolId}: ${f.error}`).join('\n');

    return {
      content: [{
        type: 'text',
        text: `Parallel composition had ${failures.length}/${toolIds.length} failures:\n${failureDetails}`
      }],
      isError: true
    };
  }

  // All succeeded
  return {
    content: successes.flatMap(r => r.content),
    isError: successes.some(r => r.isError)
  };
}
```

**Error Message Clarity**:
```
Parallel composition had 2/5 failures:
- sentiment-check: Network timeout
- spam-filter: Service unavailable (503)

Interpretation:
- Total steps: 5
- Failed steps: 2 (sentiment-check, spam-filter)
- Successful steps: 3 (query-analyzer, llm-inference, fact-check)
- Partial results: Available from 3 successful tools
```

**Benefits**:
- **Visibility**: See ALL failures, not just first one
- **Partial Results**: Successful tool outputs still available
- **Debugging**: Clear error attribution per tool

---

## RBAC Validation

### Validation Levels

**1. User Role Validation**:
```typescript
// Tool requires 'admin' role
rbac: {
  userRoles: {
    required: ['admin'],  // Must have ALL required roles
    denied: ['banned']    // Must NOT have ANY denied roles
  }
}

// User with roles: ['user'] → DENIED
// User with roles: ['admin'] → ALLOWED
// User with roles: ['admin', 'banned'] → DENIED (denied takes precedence)
```

**2. Model Tier Validation**:
```typescript
// Tool only available to premium models
rbac: {
  modelTiers: {
    allowed: ['premium'],  // If specified, model tier must be in list
    denied: ['basic']      // If specified, model tier must NOT be in list
  }
}

// Model: gpt-3.5-turbo (tier: basic) → DENIED
// Model: gpt-4 (tier: premium) → ALLOWED
```

**3. Model Role Validation**:
```typescript
// Tool requires model with 'vision' capability
rbac: {
  modelRoles: {
    required: ['vision'],
    denied: []
  }
}

// Model: gpt-4 (roles: ['llm']) → DENIED
// Model: gpt-4-vision (roles: ['llm', 'vision']) → ALLOWED
```

### Composition Per-Step RBAC

**Security-Critical Pattern**:
```typescript
async validateToolAccess(
  toolId: string,
  userId: string,
  modelId: string,
  userRoles: string[]
): Promise<RBACResult> {
  const tool = await toolRegistry.getTool(toolId);
  const model = await modelRegistry.getModel(modelId);

  // 1. Check user roles
  if (tool.rbac.userRoles.required.length > 0) {
    const hasAllRequired = tool.rbac.userRoles.required.every(r =>
      userRoles.includes(r)
    );
    if (!hasAllRequired) {
      return {
        allowed: false,
        reason: `User missing required roles: ${tool.rbac.userRoles.required.join(', ')}`
      };
    }
  }

  if (tool.rbac.userRoles.denied.some(r => userRoles.includes(r))) {
    return {
      allowed: false,
      reason: `User has denied role`
    };
  }

  // 2. Check model tier
  if (tool.rbac.modelTiers.allowed.length > 0) {
    if (!tool.rbac.modelTiers.allowed.includes(model.tier)) {
      return {
        allowed: false,
        reason: `Model tier '${model.tier}' not allowed (requires: ${tool.rbac.modelTiers.allowed.join(', ')})`
      };
    }
  }

  if (tool.rbac.modelTiers.denied.includes(model.tier)) {
    return {
      allowed: false,
      reason: `Model tier '${model.tier}' is denied`
    };
  }

  // 3. Check model roles
  if (tool.rbac.modelRoles.required.length > 0) {
    const hasAllRequired = tool.rbac.modelRoles.required.every(r =>
      model.roles.includes(r)
    );
    if (!hasAllRequired) {
      return {
        allowed: false,
        reason: `Model missing required roles: ${tool.rbac.modelRoles.required.join(', ')}`
      };
    }
  }

  return { allowed: true };
}
```

**Composition Validation** (BEFORE any execution):
```typescript
async executeComposition(compositionId, args, context) {
  const composition = await toolRegistry.getTool(compositionId);

  // CRITICAL: Validate ALL constituent tools BEFORE executing ANY
  for (const step of composition.steps) {
    const rbacResult = await this.validateToolAccess(
      step.toolId,
      context.userId,
      context.modelId,  // Uses invoking model for ALL steps
      context.userRoles
    );

    if (!rbacResult.allowed) {
      logger.warn('composition.rbac_denied', {
        compositionId,
        stepToolId: step.toolId,
        modelId: context.modelId,
        reason: rbacResult.reason
      });

      throw new Error(
        `Composition denied: constituent tool '${step.toolId}' not allowed for model ${context.modelId}: ${rbacResult.reason}`
      );
    }
  }

  logger.info('composition.rbac_validation_passed', {
    compositionId,
    modelId: context.modelId,
    steps: composition.steps.length
  });

  // Now safe to execute...
}
```

**Attack Prevention Example**:
```typescript
// Malicious composition attempt:
// User with basic tier model (gpt-3.5-turbo) tries to execute composition
// containing premium-only tool (advanced-reasoning)

const composition = {
  id: 'sneaky-composition',
  steps: [
    { toolId: 'basic-tool' },          // Allowed for basic tier ✅
    { toolId: 'advanced-reasoning' }   // Requires premium tier ❌
  ]
};

// Per-step RBAC validation:
// Step 1: basic-tool → ALLOWED (basic tier can use)
// Step 2: advanced-reasoning → DENIED (basic tier cannot use)
// Result: Composition rejected BEFORE any execution

throw new Error(
  "Composition denied: constituent tool 'advanced-reasoning' not allowed for model gpt-3.5-turbo: Model tier 'basic' not allowed (requires: premium)"
);
```

---

## Performance

### Benchmarks

**Load Test Results** (1000 iterations, internal tool):
```
Total time: 5ms
Throughput: 200,000 ops/sec
Latency Statistics:
  Min:  0.00ms
  Avg:  0.00ms
  P50:  0.00ms
  P95:  0.00ms  ← Target: < 100ms ✅
  P99:  0.00ms
  Max:  1.00ms
```

**Memory Stability** (1000 iterations):
```
Initial heap: 888 MB
Final heap: 897 MB
Memory growth: 9.00 MB
Coefficient of Variation: 0.28%  ← Very stable
```

**Cache Performance**:
```
First run avg (cache miss): 0.003ms
Second run avg (cache hit): 0.003ms
Improvement: 14.3%
```

### Performance Characteristics

| Execution Type | P95 Latency | Notes |
|---------------|-------------|-------|
| Internal Tool | < 1ms | No external calls, synchronous handlers |
| MCP Tool (local) | 10-50ms | Network call to localhost MCP server |
| MCP Tool (remote) | 50-500ms | Depends on network latency + tool execution time |
| Composition (3 sequential internal) | < 3ms | Sum of constituent tool latencies |
| Composition (3 parallel internal) | < 1ms | Concurrent execution |

### Optimization Strategies

**1. Tool Registry Caching**:
- Tool metadata cached in memory
- Reduces PostgreSQL queries
- Cache invalidation on tool updates

**2. Model Registry Caching**:
- Model metadata cached
- Shared across all executions
- Refreshed periodically

**3. MCP Client Connection Pooling**:
- Persistent connections to MCP servers
- Connection reuse across invocations
- Automatic reconnection on failure

**4. Parallel Execution for Compositions**:
- Use `Promise.allSettled()` for parallel steps
- Maximizes concurrency
- Collects all results before failing

---

## API Reference

### ToolGateway.execute()

**Signature**:
```typescript
async execute(
  toolId: string,
  args: unknown,
  context: ToolExecutionContext
): Promise<ToolResult>
```

**Parameters**:

| Parameter | Type | Description |
|-----------|------|-------------|
| `toolId` | `string` | Unique tool identifier (e.g., 'filesystem_read_file') |
| `args` | `unknown` | Tool-specific arguments (validated against tool inputSchema) |
| `context` | `ToolExecutionContext` | Execution context with user/model/session info |

**ToolExecutionContext**:
```typescript
interface ToolExecutionContext {
  userId: string;           // User identifier
  userRoles: string[];      // User roles for RBAC validation
  modelId: string;          // Model identifier (e.g., 'gpt-4')
  sessionId: string;        // Session identifier for tracking
  correlationId: string;    // Request correlation for tracing
}
```

**ToolResult**:
```typescript
interface ToolResult {
  content: Array<{
    type: 'text' | 'image' | 'resource';
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  isError: boolean;
  _meta?: {
    toolName?: string;
    annotations?: object;
  };
}
```

**Example - MCP Tool**:
```typescript
const result = await toolGateway.execute(
  'filesystem_read_file',
  { path: '/data/config.json' },
  {
    userId: 'user-123',
    userRoles: ['user'],
    modelId: 'gpt-4',
    sessionId: 'session-456',
    correlationId: 'req-789'
  }
);

if (result.isError) {
  console.error('Tool execution failed:', result.content[0].text);
} else {
  console.log('File contents:', result.content[0].text);
}
```

**Example - Composition**:
```typescript
const result = await toolGateway.execute(
  'analyze-and-respond',  // Composition ID
  { query: 'What is machine learning?' },
  context
);

// Result aggregates all step outputs
console.log('Analysis:', result.content[0].text);
console.log('Response:', result.content[1].text);
console.log('Sentiment:', result.content[2].text);
```

---

## Troubleshooting

### Common Issues

#### 1. "Tool not found" Error

**Symptom**:
```
Error: Tool not found: my-tool
```

**Causes**:
- Tool not registered in tool_registry table
- Tool status is not 'active'
- Tool ID typo

**Solution**:
```sql
-- Check tool exists and is active
SELECT id, canonical_name, source, status
FROM tool_registry
WHERE id = 'my-tool';

-- If status is 'inactive', activate it
UPDATE tool_registry
SET status = 'active'
WHERE id = 'my-tool';
```

---

#### 2. RBAC Denial Errors

**Symptom**:
```
Error: Access denied: user missing required roles: admin
```

**Causes**:
- User lacks required roles
- Model tier not allowed for tool
- Model missing required roles (e.g., 'vision')

**Debugging**:
```typescript
// Check user roles
console.log('User roles:', context.userRoles);

// Check tool RBAC requirements
const tool = await toolRegistry.getTool(toolId);
console.log('Required user roles:', tool.rbac.userRoles.required);
console.log('Denied user roles:', tool.rbac.userRoles.denied);
console.log('Allowed model tiers:', tool.rbac.modelTiers.allowed);
console.log('Denied model tiers:', tool.rbac.modelTiers.denied);

// Check model
const model = await modelRegistry.getModel(context.modelId);
console.log('Model tier:', model.tier);
console.log('Model roles:', model.roles);
```

**Solution**:
1. Grant user required roles
2. Use higher-tier model (e.g., gpt-4 instead of gpt-3.5-turbo)
3. Update tool RBAC configuration if too restrictive

---

#### 3. Composition Per-Step RBAC Denial

**Symptom**:
```
Error: Composition denied: constituent tool 'premium-tool' not allowed for model gpt-3.5-turbo
```

**Cause**:
- Composition contains tools that invoking model cannot access
- This is a **security feature**, not a bug

**Example Scenario**:
```
User with gpt-3.5-turbo (basic tier) executes composition:
  Step 1: basic-search (allowed: basic, premium) ✅
  Step 2: advanced-reasoning (allowed: premium only) ❌

Result: Composition rejected before ANY execution
```

**Solution**:
1. **Upgrade model tier**: Use premium model to execute composition
2. **Modify composition**: Remove premium-only tools from composition
3. **Update tool RBAC**: Allow basic tier for premium tool (if appropriate)

---

#### 4. Retry Exhaustion

**Symptom**:
```
Error: Max retry attempts exceeded (3/3): Network timeout
```

**Causes**:
- MCP server down or unreachable
- Network issues
- MCP server responding slowly (exceeds timeout)

**Debugging**:
```bash
# Check MCP server health
curl http://mcp-server:port/health

# Check connectivity from tool-orchestrator container
docker exec tool-orchestrator-1 ping mcp-server

# Check tool-orchestrator logs for retry attempts
docker logs tool-orchestrator-1 | grep retry.attempt_failed
```

**Solution**:
1. **Increase retry attempts**:
   ```sql
   UPDATE tool_registry
   SET config = jsonb_set(
     config,
     '{retryPolicy,maxAttempts}',
     '5'
   )
   WHERE id = 'slow-tool';
   ```

2. **Increase timeout**:
   ```sql
   UPDATE tool_registry
   SET config = jsonb_set(
     config,
     '{timeoutMs}',
     '60000'  -- 60 seconds
   )
   WHERE id = 'slow-tool';
   ```

3. **Fix MCP server**: Restart or debug MCP server

---

#### 5. Sequential Composition Fails Mid-Execution

**Symptom**:
```
Error: Sequential composition failed at step 2/5 (tool: llm-inference): Network timeout
```

**Analysis**:
- Step 1 succeeded (query-analyzer)
- Step 2 failed (llm-inference)
- Steps 3-5 NOT executed (short-circuit behavior)

**Debugging**:
```bash
# Find execution in Loki logs
docker logs tool-orchestrator-1 | grep "correlationId.*req-789"

# Look for step logs
{
  "msg": "execute_sequential.step_start",
  "toolId": "llm-inference",
  "stepIndex": 2,
  "totalSteps": 5
}
{
  "msg": "execute_sequential.step_failed",
  "toolId": "llm-inference",
  "stepIndex": 2,
  "error": "Network timeout",
  "completedSteps": 1
}
```

**Solution**:
1. **Fix failing tool**: Address llm-inference timeout (increase timeout, fix network)
2. **Reorder steps**: Move fragile steps later in sequence
3. **Use parallel strategy**: If steps are independent, execute in parallel
4. **Add retry logic**: Ensure failing tool has retry policy configured

---

#### 6. Parallel Composition Partial Failures

**Symptom**:
```
Error: Parallel composition had 2/5 failures:
- sentiment-check: Network timeout
- spam-filter: Service unavailable (503)
```

**Analysis**:
- 3 tools succeeded
- 2 tools failed
- Partial results available from successful tools

**Debugging**:
```bash
# Check which tools succeeded/failed
docker logs tool-orchestrator-1 | grep "execute_parallel"

{
  "msg": "execute_parallel.step_success",
  "toolId": "query-analyzer",
  "stepIndex": 1
}
{
  "msg": "execute_parallel.step_failed",
  "toolId": "sentiment-check",
  "stepIndex": 2,
  "error": "Network timeout"
}
```

**Solution**:
1. **Accept partial failure**: If 3/5 successes are acceptable, treat as success in calling code
2. **Fix failing tools**: Debug sentiment-check and spam-filter
3. **Switch to sequential**: If ALL tools must succeed, use sequential strategy
4. **Make tools optional**: Mark non-critical tools as optional in composition logic

---

### Loki Query Examples

**Find all executions for a correlationId**:
```
{service="tool-orchestrator", correlationId="req-789"}
```

**Find retry attempts for a tool**:
```
{service="tool-orchestrator"} |= "retry.attempt_failed" | json | toolId="filesystem_read_file"
```

**Find RBAC denials**:
```
{service="tool-orchestrator"} |= "rbac_denied"
```

**Find composition per-step RBAC denials**:
```
{service="tool-orchestrator"} |= "composition.rbac_denied"
```

**Find sequential composition failures**:
```
{service="tool-orchestrator"} |= "execute_sequential.step_failed"
```

**Find parallel composition partial failures**:
```
{service="tool-orchestrator"} |= "execute_parallel.step_failed"
```

---

## Related Documentation

- **[External MCP Server Import](./external-mcp-import.md)** - Importing third-party MCP servers (Sprint 72)
- **[Tool Lifecycle Migration Guide](./tool-lifecycle-migration.md)** - Lifecycle events, heartbeats and tool events v2 for Bit authors
- **[Tool Observability Guide](./tool-observability.md)** - Metrics, health tracking, Loki integration
- **[Tool Registry Schema](../reference/tool-registry-schema.md)** - Tool metadata structure
- **[Model Registry Schema](../reference/model-registry-schema.md)** - Model metadata structure
- **[MCP Integration Guide](./mcp-integration.md)** - Model Context Protocol setup
- **[RBAC Configuration](./rbac-configuration.md)** - Role-based access control

---

**Last Updated**: 2026-11-12 (Sprint 60)
**Version**: 0.44.0
**Status**: Production-ready
