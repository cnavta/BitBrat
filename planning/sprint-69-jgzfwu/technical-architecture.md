# Sprint 69: Event-Driven Tool Lifecycle Architecture

**Sprint**: sprint-69-jgzfwu
**Date**: 2026-11-30
**Status**: Planning
**Branch**: feature/sprint-69-jgzfwu-tool-lifecycle-architecture-ev

## Executive Summary

This document defines an event-driven tool lifecycle architecture that eliminates the dual-registration complexity discovered in Sprint 68. The system uses lifecycle events from Bits to automatically manage tool registration/unregistration, supports graceful degradation when Bits are offline, and provides a unified process for importing external MCP servers.

**Core Principles**:
1. **Event-driven synchronization**: Bits publish lifecycle events; tool-orchestrator reacts
2. **Single source of truth**: Tool definitions owned by originating Bit/MCP server
3. **Graceful degradation**: Tools remain registered when Bits are down (fail like network errors)
4. **Centralized proxy**: All tool execution routes through tool-orchestrator for security/observability
5. **Unified import**: External MCP servers follow same event-driven pattern as Bits

---

## Table of Contents

1. [Problem Statement](#1-problem-statement)
2. [Architecture Overview](#2-architecture-overview)
3. [Event Schemas](#3-event-schemas)
4. [Bit Lifecycle Events](#4-bit-lifecycle-events)
5. [Tool Registration Events](#5-tool-registration-events)
6. [Tool-Orchestrator Event Handlers](#6-tool-orchestrator-event-handlers)
7. [External MCP Server Import](#7-external-mcp-server-import)
8. [Graceful Degradation](#8-graceful-degradation)
9. [Tool Proxying & Execution](#9-tool-proxying--execution)
10. [Sequence Diagrams](#10-sequence-diagrams)
11. [Migration Path](#11-migration-path)
12. [Implementation Plan](#12-implementation-plan)

---

## 1. Problem Statement

### Sprint 68 Findings

**Dual-Registration Complexity**:
- **Self-registration**: Bits run in-memory MCP servers (ephemeral)
- **Centralized import**: Tool-orchestrator imports tools via MCP client (persistent)
- **Result**: No single source of truth, synchronization lag, circular imports, data corruption

**Specific Issues**:
1. Tool-orchestrator imported tools from itself → recursive namespace corruption (46-51 corrupted tools)
2. 83% of tools (794/959) had corrupted canonical names from namespace pollution
3. Synchronization lag: Bits update tools, registry becomes stale
4. Unclear ownership: Who owns the canonical tool definition?

### Sprint 69 Goals

1. **Event-driven tool sync**: Replace polling import with pub/sub events
2. **Circular import prevention**: Guard against self-import
3. **Clear ownership model**: Bit owns definition, orchestrator owns metrics/routing
4. **Tool lifecycle states**: Define active, deprecated, inactive states
5. **External MCP support**: Unified process for importing third-party MCP servers

---

## 2. Architecture Overview

### 2.1 High-Level Flow

```
┌─────────────────────────────────────────────────────────────────┐
│                     Event-Driven Tool Lifecycle                  │
└─────────────────────────────────────────────────────────────────┘

┌─────────────┐                              ┌──────────────────┐
│   Bit       │  lifecycle events            │ Tool-Orchestrator│
│  (Service)  │─────────────────────────────>│   (Registry)     │
└─────────────┘  • started.v1                └──────────────────┘
                 • restarted.v1                       │
                 • stopped.v1                         │ inspects tools
                 • heartbeat.v1                       │ via MCP client
                                                      ▼
┌─────────────┐                              ┌──────────────────┐
│  External   │  mcp.import.requested.v1     │  PostgreSQL      │
│ MCP Server  │─────────────────────────────>│  Tool Registry   │
└─────────────┘                              └──────────────────┘
(via brat CLI)                                       │
                                                      │ publishes
                                                      ▼
                                             ┌──────────────────┐
                                             │  Tool Events     │
                                             │ • registered.v1  │
                                             │ • updated.v1     │
                                             │ • deprecated.v1  │
                                             │ • removed.v1     │
                                             └──────────────────┘
```

### 2.2 Ownership Model

| Concern | Owner | Storage | Synchronization |
|---------|-------|---------|----------------|
| Tool definition (schema, description) | Originating Bit/MCP Server | In-memory MCP server | Event-driven (lifecycle events) |
| Tool registration (ID, namespace, metadata) | Tool-Orchestrator | PostgreSQL (`platform_tool_registry`) | Event-driven (tool events) |
| Tool execution | Tool-Orchestrator (proxy) | N/A (proxied to Bit) | Direct MCP invocation |
| Tool metrics/health | Tool-Orchestrator | PostgreSQL (time-series) | Captured during execution |
| Tool availability | Tool-Orchestrator | PostgreSQL (`status`, `lastSeenAt`) | Heartbeat events |

### 2.3 Key Design Decisions

1. **Event-driven sync replaces polling**: Bits don't poll; tool-orchestrator reacts to events
2. **Tools persist when Bits are down**: Registration remains in PostgreSQL; execution fails gracefully
3. **Circular import prevention**: Tool-orchestrator skips its own lifecycle events
4. **Heartbeat mechanism**: Bits send periodic heartbeats; orchestrator marks tools as `degraded` after threshold
5. **External MCP servers as first-class**: Same event-driven pattern, different trigger (brat CLI vs Bit lifecycle)

---

## 3. Event Schemas

### 3.1 Topic Constants

```typescript
// src/types/events.ts (additions)

// Bit lifecycle events
export const INTERNAL_BIT_STARTED_V1 = 'internal.bit.started.v1';
export const INTERNAL_BIT_RESTARTED_V1 = 'internal.bit.restarted.v1';
export const INTERNAL_BIT_STOPPED_V1 = 'internal.bit.stopped.v1';
export const INTERNAL_BIT_HEARTBEAT_V1 = 'internal.bit.heartbeat.v1';

// Tool lifecycle events (emitted by tool-orchestrator)
export const INTERNAL_TOOL_REGISTERED_V1 = 'internal.tool.registered.v1';
export const INTERNAL_TOOL_UPDATED_V1 = 'internal.tool.updated.v1';
export const INTERNAL_TOOL_DEPRECATED_V1 = 'internal.tool.deprecated.v1';
export const INTERNAL_TOOL_REMOVED_V1 = 'internal.tool.removed.v1';

// External MCP import events
export const INTERNAL_MCP_IMPORT_REQUESTED_V1 = 'internal.mcp.import.requested.v1';
export const INTERNAL_MCP_IMPORT_COMPLETED_V1 = 'internal.mcp.import.completed.v1';
export const INTERNAL_MCP_IMPORT_FAILED_V1 = 'internal.mcp.import.failed.v1';
```

### 3.2 Bit Lifecycle Event Schemas

```typescript
// src/types/events.ts

/**
 * BitLifecycleEventV1 - Base interface for all Bit lifecycle events
 */
interface BitLifecycleEventV1 {
  v: '1';
  bitName: string;              // Service name (e.g., 'llm-bot', 'persistence')
  bitCategory: 'platform' | 'domain';
  bitProfile: string;           // 'core' | 'gateway' | 'llm' | 'mcp-server'
  mcpExposure?: 'platform-only' | 'platform+domain' | 'none';

  // Service discovery
  host: string;                 // e.g., 'llm-bot.bitbrat.local'
  port: number;                 // HTTP port
  mcpEndpoint?: string;         // e.g., 'http://llm-bot:3000/mcp' (if MCP enabled)
  healthEndpoint: string;       // e.g., 'http://llm-bot:3000/healthz'

  // Event metadata
  eventType: 'started' | 'restarted' | 'stopped' | 'heartbeat';
  timestamp: string;            // ISO8601
  metadata?: {
    reason?: string;            // For 'stopped': 'manual', 'SIGTERM', 'error'
    uptime?: number;            // For 'heartbeat': milliseconds since start
    previousStatus?: string;    // For 'restarted': previous lifecycle state
    [key: string]: any;
  };
}

/**
 * BitStartedEventV1 - Published when Bit completes startup
 */
interface BitStartedEventV1 extends BitLifecycleEventV1 {
  eventType: 'started';
  mcpCapabilities?: {
    tools: number;              // Count of tools exposed
    resources: number;          // Count of resources exposed
    prompts: number;            // Count of prompts exposed
  };
}

/**
 * BitRestartedEventV1 - Published when Bit restarts (after shutdown + start)
 */
interface BitRestartedEventV1 extends BitLifecycleEventV1 {
  eventType: 'restarted';
  metadata: {
    reason: string;             // Why restarted
    previousStatus: string;     // 'running' | 'degraded' | 'stopped'
  };
}

/**
 * BitStoppedEventV1 - Published when Bit begins graceful shutdown
 */
interface BitStoppedEventV1 extends BitLifecycleEventV1 {
  eventType: 'stopped';
  metadata: {
    reason: string;             // 'manual' | 'SIGTERM' | 'SIGINT' | 'error'
    graceful: boolean;          // true if graceful shutdown, false if crash
  };
}

/**
 * BitHeartbeatEventV1 - Published periodically to indicate Bit is alive
 */
interface BitHeartbeatEventV1 extends BitLifecycleEventV1 {
  eventType: 'heartbeat';
  metadata: {
    uptime: number;             // Milliseconds since start
    health: 'healthy' | 'degraded' | 'unhealthy';
    toolCount: number;          // Current tool count
  };
}
```

### 3.3 Tool Lifecycle Event Schemas

```typescript
// src/types/events.ts

/**
 * ToolLifecycleStatus - Tool availability states
 */
type ToolLifecycleStatus = 'active' | 'deprecated' | 'inactive' | 'removed';

/**
 * ToolRegisteredEventV1 - Published when tool is registered/discovered
 */
interface ToolRegisteredEventV1 {
  v: '1';
  eventType: 'registered';
  timestamp: string;            // ISO8601

  // Tool identity
  toolId: string;               // Unique tool ID (e.g., 'mcp.persistence.bit.health')
  canonicalName: string;        // Clean name (e.g., 'bit.health')
  displayName?: string;         // Human-readable name

  // Tool metadata
  description: string;
  inputSchema: object;          // JSON Schema for tool inputs
  namespaces: string[];         // e.g., ['persistence']

  // Source tracking
  source: {
    type: 'bit' | 'external-mcp';
    name: string;               // Bit name or MCP server name
    mcpEndpoint: string;        // Where tool can be invoked
  };

  // Lifecycle
  status: 'active';
  registeredAt: string;         // ISO8601
  registeredBy: string;         // 'tool-orchestrator'
}

/**
 * ToolUpdatedEventV1 - Published when tool metadata changes
 */
interface ToolUpdatedEventV1 {
  v: '1';
  eventType: 'updated';
  timestamp: string;

  toolId: string;
  changes: {
    field: string;              // 'description' | 'inputSchema' | 'status' | etc.
    oldValue: any;
    newValue: any;
  }[];

  updatedAt: string;
  updatedBy: string;            // 'tool-orchestrator'
}

/**
 * ToolDeprecatedEventV1 - Published when tool is marked deprecated
 */
interface ToolDeprecatedEventV1 {
  v: '1';
  eventType: 'deprecated';
  timestamp: string;

  toolId: string;
  reason: string;               // Why deprecated
  replacementToolId?: string;   // Suggested replacement
  deprecatedAt: string;
  sunsetDate?: string;          // When tool will be removed (optional)
}

/**
 * ToolRemovedEventV1 - Published when tool is removed from registry
 */
interface ToolRemovedEventV1 {
  v: '1';
  eventType: 'removed';
  timestamp: string;

  toolId: string;
  reason: string;               // 'bit-stopped' | 'manual' | 'deprecated-sunset'
  removedAt: string;
  removedBy: string;            // 'tool-orchestrator' | 'admin'
}
```

### 3.4 External MCP Import Event Schemas

```typescript
// src/types/events.ts

/**
 * McpImportRequestedEventV1 - Published by brat CLI or dev MCP tool
 */
interface McpImportRequestedEventV1 {
  v: '1';
  eventType: 'requested';
  timestamp: string;
  correlationId: string;        // Track import request lifecycle

  // MCP server config
  serverName: string;           // Unique name for this MCP server
  transport: 'sse' | 'stdio';
  connectionConfig: {
    url?: string;               // For SSE transport
    command?: string;           // For stdio transport
    args?: string[];
    env?: Record<string, string>;
  };

  // Import options
  options: {
    toolFilter?: string[];      // If provided, only import these tool names
    autoUpdate: boolean;        // Auto-update on server changes (default: false)
    requiredRoles?: string[];   // RBAC roles required to use tools
  };

  // Request metadata
  requestedBy: {
    userId?: string;            // User who initiated import
    source: 'brat-cli' | 'dev-mcp-tool' | 'admin-api';
  };
}

/**
 * McpImportCompletedEventV1 - Published after successful import
 */
interface McpImportCompletedEventV1 {
  v: '1';
  eventType: 'completed';
  timestamp: string;
  correlationId: string;

  serverName: string;
  toolsImported: {
    toolId: string;
    canonicalName: string;
    status: 'registered' | 'updated' | 'skipped';
  }[];

  summary: {
    total: number;
    registered: number;
    updated: number;
    skipped: number;
  };

  completedAt: string;
}

/**
 * McpImportFailedEventV1 - Published if import fails
 */
interface McpImportFailedEventV1 {
  v: '1';
  eventType: 'failed';
  timestamp: string;
  correlationId: string;

  serverName: string;
  error: {
    code: string;               // 'CONNECTION_FAILED' | 'INVALID_SCHEMA' | 'TIMEOUT'
    message: string;
    details?: any;
  };

  failedAt: string;
}
```

---

## 4. Bit Lifecycle Events

### 4.1 Publishing Lifecycle Events

**Modification to `src/common/base-server.ts`**:

```typescript
// src/common/base-server.ts (additions)

export class Bit {
  // ... existing code ...

  private heartbeatInterval?: NodeJS.Timeout;
  private startedAt?: Date;

  /**
   * Publish bit lifecycle event to internal message bus
   */
  private async publishBitLifecycleEvent(
    eventType: 'started' | 'restarted' | 'stopped' | 'heartbeat',
    metadata?: Record<string, any>
  ): Promise<void> {
    // Skip if no publisher available (test environments)
    const pub = this.getResource<PublisherResource>('publisher');
    if (!pub) {
      this.logger.debug('bit_lifecycle.no_publisher', { eventType });
      return;
    }

    const port = (this.getApp().locals as any).port ?? 3000;
    const mcpEndpoint = this.isMcpEnabled()
      ? process.env.MCP_EXTERNAL_URL || `http://${this.serviceName}.bitbrat.local:${port}/mcp`
      : undefined;

    // Read metadata from architecture.yaml
    const arch = (this.constructor as any).loadArchitectureYaml?.() || undefined;
    const serviceConfig = arch?.services?.[this.serviceName];

    const baseEvent: BitLifecycleEventV1 = {
      v: '1',
      bitName: this.serviceName,
      bitCategory: serviceConfig?.category || 'platform',
      bitProfile: this.resolveProfile(),
      mcpExposure: this.mcpExposure,
      host: `${this.serviceName}.bitbrat.local`,
      port,
      mcpEndpoint,
      healthEndpoint: `http://${this.serviceName}:${port}/healthz`,
      eventType,
      timestamp: new Date().toISOString(),
      metadata: metadata || {},
    };

    // Augment with event-specific data
    if (eventType === 'started') {
      (baseEvent as BitStartedEventV1).mcpCapabilities = this.isMcpEnabled() ? {
        tools: this.registeredTools.size,
        resources: this.registeredResources.size,
        prompts: this.registeredPrompts.size,
      } : undefined;
    } else if (eventType === 'heartbeat') {
      const uptime = this.startedAt ? Date.now() - this.startedAt.getTime() : 0;
      (baseEvent as BitHeartbeatEventV1).metadata = {
        uptime,
        health: await this.computeHealthStatus(),
        toolCount: this.registeredTools.size,
      };
    }

    const topicMap = {
      started: INTERNAL_BIT_STARTED_V1,
      restarted: INTERNAL_BIT_RESTARTED_V1,
      stopped: INTERNAL_BIT_STOPPED_V1,
      heartbeat: INTERNAL_BIT_HEARTBEAT_V1,
    };

    const topic = topicMap[eventType];

    try {
      await pub.publishJson(baseEvent, { eventType: topic });
      this.logger.info('bit_lifecycle.event_published', { eventType, topic });
    } catch (err: any) {
      this.logger.warn('bit_lifecycle.event_publish_failed', {
        eventType,
        error: err.message
      });
    }
  }

  /**
   * Compute current health status (healthy, degraded, unhealthy)
   */
  private async computeHealthStatus(): Promise<'healthy' | 'degraded' | 'unhealthy'> {
    // Check if readiness check is defined and failing
    const readinessCheck = (this as any).readinessCheck;
    if (readinessCheck) {
      try {
        const isReady = await readinessCheck();
        if (!isReady) return 'degraded';
      } catch {
        return 'unhealthy';
      }
    }
    return 'healthy';
  }

  /**
   * Start heartbeat timer (default: every 30 seconds)
   */
  private startHeartbeat(): void {
    const intervalMs = this.getConfig('BIT_HEARTBEAT_INTERVAL_MS', {
      default: 30000  // 30 seconds
    });

    this.heartbeatInterval = setInterval(async () => {
      await this.publishBitLifecycleEvent('heartbeat');
    }, intervalMs);

    this.logger.debug('bit_lifecycle.heartbeat_started', { intervalMs });
  }

  /**
   * Stop heartbeat timer
   */
  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
      this.logger.debug('bit_lifecycle.heartbeat_stopped');
    }
  }

  /**
   * Modified start() to publish started event
   */
  async start(port: number, host = '0.0.0.0'): Promise<void> {
    this.startedAt = new Date();

    // ... existing startup hooks logic ...
    for (const fn of this.startupHooks) {
      await fn(port, host);
    }

    this.app.locals.port = port;
    await new Promise<void>((resolve) => {
      this.app.listen(port, host, () => resolve());
    });

    this.logger.info('listening', { host, port });

    // Publish MCP registration (existing behavior)
    if (this.isMcpEnabled()) {
      await this.publishRegistration();
    }

    // NEW: Publish bit.started event
    await this.publishBitLifecycleEvent('started');

    // NEW: Start heartbeat
    this.startHeartbeat();
  }

  /**
   * Modified close() to publish stopped event
   */
  public async close(reason: string = 'manual'): Promise<void> {
    if (this.shutdownBound) return;
    this.shutdownBound = true;

    this.logger.info('base_server.shutdown.start', { reason });

    // NEW: Stop heartbeat
    this.stopHeartbeat();

    // NEW: Publish bit.stopped event
    await this.publishBitLifecycleEvent('stopped', {
      reason,
      graceful: !reason.includes('error'),
    });

    // ... existing shutdown logic ...
    // Story 2: Clear debug message cache cleanup interval
    if (this.debugCacheCleanupInterval) {
      clearInterval(this.debugCacheCleanupInterval);
      this.debugCacheCleanupInterval = undefined;
    }

    // Bit model: run profile-registered shutdown hooks
    for (const fn of this.shutdownHooks.splice(0)) {
      try {
        await fn(reason);
      } catch (e: any) {
        this.logger.warn('bit.shutdown_hook.error', { error: e?.message || String(e) });
      }
    }

    // ... rest of shutdown logic ...
  }
}
```

### 4.2 Heartbeat Mechanism

**Purpose**: Detect Bits that have stopped responding without sending shutdown events (crashes, network partitions)

**Configuration** (via `architecture.yaml` or environment variables):
```yaml
# global or per-service
env:
  - BIT_HEARTBEAT_INTERVAL_MS=30000     # How often Bit sends heartbeat (default: 30s)
  - BIT_HEARTBEAT_TIMEOUT_MS=90000      # How long orchestrator waits before marking degraded (default: 90s)
```

**Flow**:
1. Bit publishes `internal.bit.heartbeat.v1` every 30 seconds
2. Tool-orchestrator updates `lastHeartbeatAt` timestamp in registry
3. If `lastHeartbeatAt` exceeds threshold (90s), mark tools as `degraded`
4. Tools remain registered but execution may fail (network-like behavior)

---

## 5. Tool Registration Events

### 5.1 When Tool Events are Published

Tool events are published BY tool-orchestrator (not by Bits) after tool discovery:

| Trigger | Event Published | Condition |
|---------|----------------|-----------|
| Bit publishes `bit.started.v1` | `tool.registered.v1` (per tool) | Tool not in registry |
| Bit publishes `bit.started.v1` | `tool.updated.v1` (per tool) | Tool exists but schema/description changed |
| Bit publishes `bit.stopped.v1` | `tool.deprecated.v1` (per tool) | Tool status changed to `deprecated` |
| Bit heartbeat timeout | `tool.deprecated.v1` (per tool) | No heartbeat for >90s, status → `degraded` |
| Manual deprecation (admin tool) | `tool.deprecated.v1` | Admin marks tool as deprecated |
| Manual removal (admin tool) | `tool.removed.v1` | Admin deletes tool from registry |
| Bit fully decommissioned | `tool.removed.v1` (per tool) | Bit not seen for >7 days (configurable) |

### 5.2 Publishing Tool Events

**Location**: `src/apps/tool-orchestrator-service.ts` or dedicated module

```typescript
// src/apps/tool-orchestrator-service/modules/registry/tool-event-publisher.ts

export class ToolEventPublisher {
  constructor(
    private logger: Logger,
    private publisher: PublisherResource
  ) {}

  async publishToolRegistered(tool: ToolRegistryDocument): Promise<void> {
    const event: ToolRegisteredEventV1 = {
      v: '1',
      eventType: 'registered',
      timestamp: new Date().toISOString(),
      toolId: tool.id,
      canonicalName: tool.canonicalName,
      displayName: tool.displayName,
      description: tool.description || '',
      inputSchema: tool.inputSchema,
      namespaces: tool.namespaces || [],
      source: {
        type: tool.source === 'mcp' ? 'bit' : 'external-mcp',
        name: tool.originServer || 'unknown',
        mcpEndpoint: tool.sourceMetadata?.mcpServer?.url || '',
      },
      status: 'active',
      registeredAt: tool.createdAt || new Date().toISOString(),
      registeredBy: 'tool-orchestrator',
    };

    await this.publisher.publishJson(event, {
      eventType: INTERNAL_TOOL_REGISTERED_V1
    });

    this.logger.info('tool_event.registered_published', {
      toolId: tool.id,
      canonicalName: tool.canonicalName,
    });
  }

  async publishToolUpdated(
    toolId: string,
    changes: { field: string; oldValue: any; newValue: any }[]
  ): Promise<void> {
    const event: ToolUpdatedEventV1 = {
      v: '1',
      eventType: 'updated',
      timestamp: new Date().toISOString(),
      toolId,
      changes,
      updatedAt: new Date().toISOString(),
      updatedBy: 'tool-orchestrator',
    };

    await this.publisher.publishJson(event, {
      eventType: INTERNAL_TOOL_UPDATED_V1
    });

    this.logger.info('tool_event.updated_published', { toolId, changeCount: changes.length });
  }

  async publishToolDeprecated(
    toolId: string,
    reason: string,
    replacementToolId?: string,
    sunsetDate?: string
  ): Promise<void> {
    const event: ToolDeprecatedEventV1 = {
      v: '1',
      eventType: 'deprecated',
      timestamp: new Date().toISOString(),
      toolId,
      reason,
      replacementToolId,
      deprecatedAt: new Date().toISOString(),
      sunsetDate,
    };

    await this.publisher.publishJson(event, {
      eventType: INTERNAL_TOOL_DEPRECATED_V1
    });

    this.logger.info('tool_event.deprecated_published', { toolId, reason });
  }

  async publishToolRemoved(
    toolId: string,
    reason: string,
    removedBy: string
  ): Promise<void> {
    const event: ToolRemovedEventV1 = {
      v: '1',
      eventType: 'removed',
      timestamp: new Date().toISOString(),
      toolId,
      reason,
      removedAt: new Date().toISOString(),
      removedBy,
    };

    await this.publisher.publishJson(event, {
      eventType: INTERNAL_TOOL_REMOVED_V1
    });

    this.logger.info('tool_event.removed_published', { toolId, reason, removedBy });
  }
}
```

---

## 6. Tool-Orchestrator Event Handlers

### 6.1 Bit Lifecycle Event Handlers

**Location**: `src/apps/tool-orchestrator-service.ts`

```typescript
// src/apps/tool-orchestrator-service.ts (additions)

import { IDocumentStore, BatchOperation } from '../../common/persistence/interfaces';

export class ToolOrchestratorServer extends Bit {
  private toolEventPublisher?: ToolEventPublisher;
  private store!: IDocumentStore; // DocumentStore for all persistence

  async setup(): Promise<void> {
    // ... existing setup ...

    // Initialize DocumentStore (already done in existing code)
    this.store = await createDocumentStore();

    // Initialize ToolEventPublisher
    const pub = this.getResource<PublisherResource>('publisher');
    if (pub) {
      this.toolEventPublisher = new ToolEventPublisher(this.getLogger() as any, pub);
    }

    // Subscribe to bit lifecycle events
    await this.onMessage({
      destination: INTERNAL_BIT_STARTED_V1,
      queue: 'tool-orchestrator',
      ack: 'explicit'
    }, async (event: BitStartedEventV1, _attrs, ctx) => {
      await this.handleBitStarted(event);
      await ctx.ack();
    });

    await this.onMessage({
      destination: INTERNAL_BIT_RESTARTED_V1,
      queue: 'tool-orchestrator',
      ack: 'explicit'
    }, async (event: BitRestartedEventV1, _attrs, ctx) => {
      await this.handleBitRestarted(event);
      await ctx.ack();
    });

    await this.onMessage({
      destination: INTERNAL_BIT_STOPPED_V1,
      queue: 'tool-orchestrator',
      ack: 'explicit'
    }, async (event: BitStoppedEventV1, _attrs, ctx) => {
      await this.handleBitStopped(event);
      await ctx.ack();
    });

    await this.onMessage({
      destination: INTERNAL_BIT_HEARTBEAT_V1,
      queue: 'tool-orchestrator',
      ack: 'explicit'
    }, async (event: BitHeartbeatEventV1, _attrs, ctx) => {
      await this.handleBitHeartbeat(event);
      await ctx.ack();
    });
  }

  /**
   * Handle bit.started.v1: Discover and register tools
   */
  private async handleBitStarted(event: BitStartedEventV1): Promise<void> {
    this.getLogger().info('bit_lifecycle.started_received', {
      bitName: event.bitName,
      mcpExposure: event.mcpExposure,
      toolCount: event.mcpCapabilities?.tools,
    });

    // Guard: Don't import tools from ourselves (prevent circular import)
    if (event.bitName === this.serviceName) {
      this.getLogger().debug('bit_lifecycle.skipping_self', { bitName: event.bitName });
      return;
    }

    // Store bit metadata using DocumentStore
    const bitDoc = {
      bitName: event.bitName,
      category: event.bitCategory,
      profile: event.bitProfile,
      mcpExposure: event.mcpExposure,
      host: event.host,
      port: event.port,
      mcpEndpoint: event.mcpEndpoint,
      healthEndpoint: event.healthEndpoint,
      status: 'active',
      lastHeartbeatAt: new Date().toISOString(),
      startedAt: event.timestamp,
      metadata: event.metadata || {},
      updatedAt: new Date().toISOString(),
    };

    await this.store.set('bit_registry', event.bitName, bitDoc);

    // Skip if Bit doesn't expose MCP tools
    if (!event.mcpEndpoint || event.mcpExposure === 'none') {
      this.getLogger().debug('bit_lifecycle.no_mcp_exposure', { bitName: event.bitName });
      return;
    }

    // Discover tools via MCP client
    try {
      await this.discoverAndRegisterTools({
        name: event.bitName,
        url: event.mcpEndpoint,
        transport: 'sse',
        source: 'bit',
      });
    } catch (err: any) {
      this.getLogger().error('bit_lifecycle.tool_discovery_failed', {
        bitName: event.bitName,
        error: err.message,
      });
    }
  }

  /**
   * Handle bit.stopped.v1: Mark tools as deprecated/inactive
   */
  private async handleBitStopped(event: BitStoppedEventV1): Promise<void> {
    this.getLogger().info('bit_lifecycle.stopped_received', {
      bitName: event.bitName,
      reason: event.metadata.reason,
      graceful: event.metadata.graceful,
    });

    // Update bit registry status using DocumentStore
    const bitDoc = await this.store.get('bit_registry', event.bitName);
    if (bitDoc) {
      await this.store.set('bit_registry', event.bitName, {
        ...bitDoc,
        status: 'stopped',
        stoppedAt: event.timestamp,
        updatedAt: new Date().toISOString(),
      });
    }

    // Query all tools from this Bit using DocumentStore
    const tools = await this.store.query<ToolRegistryDocument>('platform_tool_registry', {
      filters: [{
        field: 'originServer',
        operator: '==',
        value: event.bitName,
      }],
    });

    this.getLogger().info('bit_lifecycle.deprecating_tools', {
      bitName: event.bitName,
      toolCount: tools.length,
    });

    // Mark tools as deprecated (NOT removed - graceful degradation)
    for (const tool of tools) {
      // Update tool status using DocumentStore merge
      await this.store.set('platform_tool_registry', tool.id, {
        data: {
          ...tool.data,
          status: 'deprecated',
          deprecatedAt: new Date().toISOString(),
          deprecatedReason: `Bit stopped: ${event.metadata.reason}`,
        },
        updatedAt: new Date().toISOString(),
      }, true); // merge=true to preserve other fields

      // Publish tool.deprecated event
      if (this.toolEventPublisher) {
        await this.toolEventPublisher.publishToolDeprecated(
          tool.id,
          `Source Bit stopped: ${event.metadata.reason}`
        );
      }
    }
  }

  /**
   * Handle bit.heartbeat.v1: Update lastSeenAt timestamp
   */
  private async handleBitHeartbeat(event: BitHeartbeatEventV1): Promise<void> {
    this.getLogger().debug('bit_lifecycle.heartbeat_received', {
      bitName: event.bitName,
      health: event.metadata.health,
      uptime: event.metadata.uptime,
    });

    // Update bit registry using DocumentStore merge
    await this.store.set('bit_registry', event.bitName, {
      lastHeartbeatAt: event.timestamp,
      metadata: event.metadata,
      updatedAt: new Date().toISOString(),
    }, true); // merge=true to preserve other fields

    // Query all tools from this Bit using DocumentStore
    const tools = await this.store.query<ToolRegistryDocument>('platform_tool_registry', {
      filters: [{
        field: 'originServer',
        operator: '==',
        value: event.bitName,
      }],
    });

    // Batch update tool statuses for efficiency
    const batchOps: BatchOperation[] = [];

    for (const tool of tools) {
      const updatedData: any = {
        data: {
          ...tool.data,
          lastSeenAt: event.timestamp,
        },
        updatedAt: new Date().toISOString(),
      };

      // If Bit health is degraded, mark tools as degraded
      if (event.metadata.health === 'degraded') {
        updatedData.data.status = 'degraded';
        updatedData.data.statusReason = 'Source Bit health degraded';
      } else if (tool.data.status === 'degraded') {
        // Bit recovered, restore tool to active
        updatedData.data.status = 'active';
        updatedData.data.statusReason = 'Source Bit health restored';
      }

      batchOps.push({
        type: 'set',
        collection: 'platform_tool_registry',
        id: tool.id,
        data: updatedData,
        merge: true,
      });
    }

    // Execute batch update if we have operations
    if (batchOps.length > 0) {
      await this.store.batch(batchOps);
    }
  }

  /**
   * Discover tools from MCP server and register/update in registry
   */
  private async discoverAndRegisterTools(config: {
    name: string;
    url: string;
    transport: 'sse' | 'stdio';
    source: 'bit' | 'external-mcp';
  }): Promise<void> {
    this.getLogger().info('tool_discovery.starting', { name: config.name });

    // Connect to MCP server via client manager
    const client = await this.mcpClientManager!.connectServer({
      name: config.name,
      transport: config.transport,
      url: config.url,
    });

    // List tools
    const { tools } = await client.listTools();
    this.getLogger().info('tool_discovery.tools_listed', {
      name: config.name,
      toolCount: tools.length,
    });

    // Register each tool
    for (const tool of tools) {
      try {
        const existingTool = await this.toolRegistry!.getToolById(tool.name);

        if (existingTool) {
          // Tool exists - check if schema changed
          const changes = this.detectToolChanges(existingTool, tool);

          if (changes.length > 0) {
            await this.toolRegistry!.updateTool(tool.name, {
              description: tool.description,
              inputSchema: tool.inputSchema,
            });

            if (this.toolEventPublisher) {
              await this.toolEventPublisher.publishToolUpdated(tool.name, changes);
            }

            this.getLogger().info('tool_discovery.tool_updated', {
              toolId: tool.name,
              changeCount: changes.length,
            });
          }
        } else {
          // New tool - register
          const toolDoc = this.buildToolRegistryDocument(tool, config);
          await this.toolRegistry!.registerTool(toolDoc);

          if (this.toolEventPublisher) {
            await this.toolEventPublisher.publishToolRegistered(toolDoc);
          }

          this.getLogger().info('tool_discovery.tool_registered', {
            toolId: tool.name,
            canonicalName: toolDoc.canonicalName,
          });
        }
      } catch (err: any) {
        this.getLogger().warn('tool_discovery.tool_registration_failed', {
          toolName: tool.name,
          error: err.message,
        });
      }
    }
  }

  /**
   * Detect changes between existing tool and newly discovered tool
   */
  private detectToolChanges(
    existing: ToolRegistryDocument,
    discovered: { name: string; description: string; inputSchema: any }
  ): { field: string; oldValue: any; newValue: any }[] {
    const changes: { field: string; oldValue: any; newValue: any }[] = [];

    if (existing.description !== discovered.description) {
      changes.push({
        field: 'description',
        oldValue: existing.description,
        newValue: discovered.description,
      });
    }

    if (JSON.stringify(existing.inputSchema) !== JSON.stringify(discovered.inputSchema)) {
      changes.push({
        field: 'inputSchema',
        oldValue: existing.inputSchema,
        newValue: discovered.inputSchema,
      });
    }

    return changes;
  }

  /**
   * Build ToolRegistryDocument from discovered MCP tool
   */
  private buildToolRegistryDocument(
    tool: { name: string; description: string; inputSchema: any },
    config: { name: string; url: string; source: 'bit' | 'external-mcp' }
  ): ToolRegistryDocument {
    // Extract canonical name (e.g., 'mcp.persistence.bit.health' → 'bit.health')
    const canonicalName = this.extractCanonicalName(tool.name);

    return {
      id: tool.name,
      canonicalName,
      displayName: tool.name,
      description: tool.description || '',
      inputSchema: tool.inputSchema,
      source: config.source === 'bit' ? 'mcp' : 'external-mcp',
      originServer: config.name,
      namespaces: [config.name],
      sourceMetadata: {
        mcpServer: {
          name: config.name,
          url: config.url,
          transport: 'sse',
        },
      },
      data: {
        status: 'active',
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as ToolRegistryDocument;
  }

  /**
   * Extract canonical name from full tool ID
   * (Reuses Sprint 68 logic)
   */
  private extractCanonicalName(toolId: string): string {
    // ... Sprint 68 canonical name extraction logic ...
    const sanitizedId = toolId.replace(/[:\/]/g, '.');
    const withoutMcpPrefix = sanitizedId.replace(/^mcp\./, '');
    const parts = withoutMcpPrefix.split('.');

    const toolNameIndex = parts.findIndex(p =>
      p.includes('_') ||
      p.startsWith('bit.') ||
      ['get', 'list', 'create', 'update', 'delete'].includes(p)
    );

    if (toolNameIndex >= 0) {
      return parts.slice(toolNameIndex).join('.');
    }

    return parts[parts.length - 1];
  }
}
```

### 6.2 Heartbeat Timeout Detection

**Background task** in tool-orchestrator to detect stale Bits:

```typescript
// src/apps/tool-orchestrator-service.ts (additions)

export class ToolOrchestratorServer extends Bit {
  private heartbeatCheckInterval?: NodeJS.Timeout;

  async setup(): Promise<void> {
    // ... existing setup ...

    // Start heartbeat timeout checker
    this.startHeartbeatTimeoutChecker();
  }

  private startHeartbeatTimeoutChecker(): void {
    const checkIntervalMs = this.getConfig('HEARTBEAT_CHECK_INTERVAL_MS', {
      default: 60000  // Check every 60 seconds
    });

    const timeoutMs = this.getConfig('BIT_HEARTBEAT_TIMEOUT_MS', {
      default: 90000  // 90 seconds
    });

    this.heartbeatCheckInterval = setInterval(async () => {
      await this.checkForStaleTools(timeoutMs);
    }, checkIntervalMs);

    this.getLogger().info('heartbeat_timeout_checker.started', {
      checkIntervalMs,
      timeoutMs,
    });
  }

  private async checkForStaleTools(timeoutMs: number): Promise<void> {
    const thresholdDate = new Date(Date.now() - timeoutMs);

    // Query tools not seen since threshold using DocumentStore
    // Note: This requires a custom query since we're comparing timestamps
    // We'll query all active/degraded tools and filter in-memory
    const activeTools = await this.store.query<ToolRegistryDocument>('platform_tool_registry', {
      filters: [
        {
          field: 'data.status',
          operator: 'in',
          value: ['active', 'degraded'],
        }
      ],
    });

    // Filter tools with stale lastSeenAt
    const staleTools = activeTools.filter(tool => {
      const lastSeenAt = tool.data?.lastSeenAt;
      if (!lastSeenAt) return true; // No lastSeenAt = stale
      return new Date(lastSeenAt) < thresholdDate;
    });

    if (staleTools.length === 0) return;

    this.getLogger().warn('heartbeat_timeout_checker.stale_tools_detected', {
      count: staleTools.length,
      threshold: thresholdDate.toISOString(),
    });

    // Batch update stale tools
    const batchOps: BatchOperation[] = [];

    for (const tool of staleTools) {
      // Skip if already deprecated
      if (tool.data.status === 'deprecated') continue;

      batchOps.push({
        type: 'set',
        collection: 'platform_tool_registry',
        id: tool.id,
        data: {
          data: {
            ...tool.data,
            status: 'degraded',
            statusReason: `No heartbeat received for ${timeoutMs}ms`,
            deprecatedAt: new Date().toISOString(),
          },
          updatedAt: new Date().toISOString(),
        },
        merge: true,
      });

      if (this.toolEventPublisher) {
        await this.toolEventPublisher.publishToolDeprecated(
          tool.id,
          `Source Bit heartbeat timeout (${timeoutMs}ms)`
        );
      }

      this.getLogger().info('heartbeat_timeout_checker.tool_deprecated', {
        toolId: tool.id,
        originServer: tool.originServer,
        lastSeenAt: tool.data.lastSeenAt,
      });
    }

    // Execute batch update
    if (batchOps.length > 0) {
      await this.store.batch(batchOps);
    }
  }
}
```

---

## 7. External MCP Server Import

### 7.1 Dev MCP Tool

**Location**: `src/apps/dev-mcp/tools/mcp-import.ts`

```typescript
// src/apps/dev-mcp/tools/mcp-import.ts

import { z } from 'zod';
import { randomUUID } from 'crypto';

const McpImportSchema = z.object({
  serverName: z.string().describe('Unique name for this MCP server'),
  transport: z.enum(['sse', 'stdio']).describe('Transport type'),
  url: z.string().optional().describe('URL for SSE transport'),
  command: z.string().optional().describe('Command for stdio transport'),
  args: z.array(z.string()).optional().describe('Arguments for stdio command'),
  toolFilter: z.array(z.string()).optional().describe('Only import these tool names'),
  autoUpdate: z.boolean().default(false).describe('Auto-update on server changes'),
  requiredRoles: z.array(z.string()).optional().describe('RBAC roles required'),
});

export function registerMcpImportTool(bit: Bit) {
  bit.registerTool(
    'mcp.import',
    'Import tools from an external MCP server',
    McpImportSchema,
    async (args, extra) => {
      const pub = bit.getResource<PublisherResource>('publisher');
      if (!pub) {
        return {
          content: [{ type: 'text', text: 'Error: Publisher not available' }],
          isError: true,
        };
      }

      // Validate transport-specific requirements
      if (args.transport === 'sse' && !args.url) {
        return {
          content: [{ type: 'text', text: 'Error: url required for SSE transport' }],
          isError: true,
        };
      }

      if (args.transport === 'stdio' && !args.command) {
        return {
          content: [{ type: 'text', text: 'Error: command required for stdio transport' }],
          isError: true,
        };
      }

      // Publish mcp.import.requested event
      const correlationId = randomUUID();
      const event: McpImportRequestedEventV1 = {
        v: '1',
        eventType: 'requested',
        timestamp: new Date().toISOString(),
        correlationId,
        serverName: args.serverName,
        transport: args.transport,
        connectionConfig: {
          url: args.url,
          command: args.command,
          args: args.args,
        },
        options: {
          toolFilter: args.toolFilter,
          autoUpdate: args.autoUpdate,
          requiredRoles: args.requiredRoles,
        },
        requestedBy: {
          userId: extra?.userId,
          source: 'dev-mcp-tool',
        },
      };

      await pub.publishJson(event, {
        eventType: INTERNAL_MCP_IMPORT_REQUESTED_V1
      });

      return {
        content: [{
          type: 'text',
          text: `MCP import requested for server: ${args.serverName}\n` +
                `Correlation ID: ${correlationId}\n` +
                `Tool-orchestrator will process this request asynchronously.`,
        }],
      };
    }
  );
}
```

### 7.2 Brat CLI Command

**Location**: `tools/brat/src/oclif-commands/tool/import.ts`

```typescript
// tools/brat/src/oclif-commands/tool/import.ts

import { Flags } from '@oclif/core';
import { BratCommand } from '../base';
import { randomUUID } from 'crypto';

export default class ToolImport extends BratCommand {
  static description = 'Import tools from an external MCP server';

  static examples = [
    '<%= config.bin %> <%= command.id %> my-mcp-server --url http://localhost:3001/mcp',
    '<%= config.bin %> <%= command.id %> local-tools --command "node" --args "mcp-server.js"',
    '<%= config.bin %> <%= command.id %> filtered --url http://server:3000/mcp --filter tool1,tool2',
  ];

  static flags = {
    ...BratCommand.baseFlags,
    url: Flags.string({
      description: 'MCP server URL (for SSE transport)',
      exclusive: ['command'],
    }),
    command: Flags.string({
      description: 'Command to run (for stdio transport)',
      exclusive: ['url'],
    }),
    args: Flags.string({
      description: 'Command arguments (comma-separated)',
      dependsOn: ['command'],
    }),
    filter: Flags.string({
      description: 'Only import these tool names (comma-separated)',
    }),
    'auto-update': Flags.boolean({
      description: 'Auto-update tools when server changes',
      default: false,
    }),
    'required-roles': Flags.string({
      description: 'RBAC roles required to use imported tools (comma-separated)',
    }),
    wait: Flags.boolean({
      description: 'Wait for import to complete',
      default: false,
    }),
  };

  static args = [
    {
      name: 'serverName',
      required: true,
      description: 'Unique name for this MCP server',
    },
  ];

  async run(): Promise<void> {
    const { args, flags } = await this.parse(ToolImport);

    // Validate transport
    if (!flags.url && !flags.command) {
      this.error('Must provide either --url (SSE) or --command (stdio)');
    }

    const transport = flags.url ? 'sse' : 'stdio';

    // Parse comma-separated values
    const toolFilter = flags.filter ? flags.filter.split(',').map(s => s.trim()) : undefined;
    const commandArgs = flags.args ? flags.args.split(',').map(s => s.trim()) : undefined;
    const requiredRoles = flags['required-roles']
      ? flags['required-roles'].split(',').map(s => s.trim())
      : undefined;

    // Build import request event
    const correlationId = randomUUID();
    const event = {
      v: '1',
      eventType: 'requested',
      timestamp: new Date().toISOString(),
      correlationId,
      serverName: args.serverName,
      transport,
      connectionConfig: {
        url: flags.url,
        command: flags.command,
        args: commandArgs,
      },
      options: {
        toolFilter,
        autoUpdate: flags['auto-update'],
        requiredRoles,
      },
      requestedBy: {
        source: 'brat-cli',
      },
    };

    this.logger.info('Publishing MCP import request', {
      serverName: args.serverName,
      correlationId,
    });

    // Publish event (requires NATS/PubSub connection)
    // TODO: Add publisher integration to brat CLI
    await this.publishEvent('internal.mcp.import.requested.v1', event);

    this.log(`✅ MCP import requested for server: ${args.serverName}`);
    this.log(`   Correlation ID: ${correlationId}`);

    if (flags.wait) {
      this.log('   Waiting for import to complete...');
      // TODO: Poll for completion/failed event using correlationId
      await this.waitForImportCompletion(correlationId);
    } else {
      this.log('   Tool-orchestrator will process this request asynchronously.');
      this.log(`   Check status: brat tool list --server ${args.serverName}`);
    }
  }

  private async publishEvent(topic: string, event: any): Promise<void> {
    // TODO: Implement NATS/PubSub publishing from brat CLI
    // For now, placeholder
    throw new Error('Event publishing from brat CLI not yet implemented');
  }

  private async waitForImportCompletion(correlationId: string): Promise<void> {
    // TODO: Subscribe to completion/failed events
    throw new Error('Wait functionality not yet implemented');
  }
}
```

### 7.3 External MCP Import Handler

**Location**: `src/apps/tool-orchestrator-service.ts`

```typescript
// src/apps/tool-orchestrator-service.ts (additions)

export class ToolOrchestratorServer extends Bit {
  async setup(): Promise<void> {
    // ... existing setup ...

    // Subscribe to external MCP import requests
    await this.onMessage({
      destination: INTERNAL_MCP_IMPORT_REQUESTED_V1,
      queue: 'tool-orchestrator',
      ack: 'explicit'
    }, async (event: McpImportRequestedEventV1, _attrs, ctx) => {
      await this.handleMcpImportRequested(event);
      await ctx.ack();
    });
  }

  /**
   * Handle mcp.import.requested.v1: Connect to external MCP server and import tools
   */
  private async handleMcpImportRequested(event: McpImportRequestedEventV1): Promise<void> {
    this.getLogger().info('mcp_import.requested_received', {
      serverName: event.serverName,
      correlationId: event.correlationId,
      transport: event.transport,
    });

    const pub = this.getResource<PublisherResource>('publisher');

    try {
      // Discover and register tools
      await this.discoverAndRegisterTools({
        name: event.serverName,
        url: event.connectionConfig.url || '',
        transport: event.transport,
        source: 'external-mcp',
        toolFilter: event.options.toolFilter,
        requiredRoles: event.options.requiredRoles,
      });

      // Query imported tools
      const importedTools = await this.toolRegistry!.queryTools({
        originServer: event.serverName,
      });

      // Build summary
      const summary = {
        total: importedTools.length,
        registered: importedTools.filter(t => t.data.status === 'active').length,
        updated: 0,  // TODO: Track during import
        skipped: 0,
      };

      // Publish completion event
      if (pub) {
        const completionEvent: McpImportCompletedEventV1 = {
          v: '1',
          eventType: 'completed',
          timestamp: new Date().toISOString(),
          correlationId: event.correlationId,
          serverName: event.serverName,
          toolsImported: importedTools.map(t => ({
            toolId: t.id,
            canonicalName: t.canonicalName,
            status: 'registered',
          })),
          summary,
          completedAt: new Date().toISOString(),
        };

        await pub.publishJson(completionEvent, {
          eventType: INTERNAL_MCP_IMPORT_COMPLETED_V1
        });
      }

      this.getLogger().info('mcp_import.completed', {
        serverName: event.serverName,
        correlationId: event.correlationId,
        toolCount: summary.total,
      });
    } catch (err: any) {
      this.getLogger().error('mcp_import.failed', {
        serverName: event.serverName,
        correlationId: event.correlationId,
        error: err.message,
      });

      // Publish failure event
      if (pub) {
        const failureEvent: McpImportFailedEventV1 = {
          v: '1',
          eventType: 'failed',
          timestamp: new Date().toISOString(),
          correlationId: event.correlationId,
          serverName: event.serverName,
          error: {
            code: 'IMPORT_FAILED',
            message: err.message,
          },
          failedAt: new Date().toISOString(),
        };

        await pub.publishJson(failureEvent, {
          eventType: INTERNAL_MCP_IMPORT_FAILED_V1
        });
      }
    }
  }
}
```

---

## 8. Graceful Degradation

### 8.1 Tool Status States

| Status | Description | Execution Behavior | Transition From |
|--------|-------------|-------------------|----------------|
| `active` | Tool is registered and Bit is healthy | Execute normally | (initial state) |
| `degraded` | Bit heartbeat timeout or health degraded | Execute (may fail), warn user | `active` |
| `deprecated` | Bit stopped or tool marked deprecated | Execute (may fail), show deprecation warning | `active`, `degraded` |
| `inactive` | Tool disabled by admin | Reject execution, show error | `deprecated` |
| `removed` | Tool deleted from registry | Not discoverable | `inactive` |

### 8.2 Tool Execution Flow with Graceful Degradation

**Location**: `src/apps/tool-orchestrator-service.ts` (or tool-gateway if proxying)

```typescript
// Tool execution handler in tool-orchestrator

async executeTool(toolId: string, args: any, context: any): Promise<CallToolResult> {
  // 1. Lookup tool in registry using DocumentStore
  const tool = await this.store.get<ToolRegistryDocument>('platform_tool_registry', toolId);

  if (!tool) {
    return {
      content: [{
        type: 'text',
        text: `Error: Tool '${toolId}' not found in registry`
      }],
      isError: true,
    };
  }

  // 2. Check tool status
  if (tool.data.status === 'removed') {
    return {
      content: [{
        type: 'text',
        text: `Error: Tool '${toolId}' has been removed`
      }],
      isError: true,
    };
  }

  if (tool.data.status === 'inactive') {
    return {
      content: [{
        type: 'text',
        text: `Error: Tool '${toolId}' is inactive`
      }],
      isError: true,
    };
  }

  // 3. Warn if degraded/deprecated
  let warningPrefix = '';
  if (tool.data.status === 'degraded') {
    warningPrefix = `⚠️ Warning: Tool is degraded (source Bit may be unhealthy). `;
  } else if (tool.data.status === 'deprecated') {
    warningPrefix = `⚠️ Warning: Tool is deprecated. `;
  }

  // 4. Attempt execution via MCP client
  try {
    const client = await this.mcpClientManager!.getClient(tool.originServer);

    if (!client) {
      // Bit is offline - graceful degradation
      return {
        content: [{
          type: 'text',
          text: warningPrefix +
                `Error: Unable to connect to source Bit '${tool.originServer}'. ` +
                `The tool is registered but the Bit appears to be offline.`,
        }],
        isError: true,
      };
    }

    // Execute tool
    const result = await client.callTool({ name: toolId, arguments: args });

    // Prepend warning if degraded/deprecated
    if (warningPrefix && result.content?.[0]?.type === 'text') {
      result.content[0].text = warningPrefix + result.content[0].text;
    }

    return result;
  } catch (err: any) {
    // Network/execution error - graceful degradation
    return {
      content: [{
        type: 'text',
        text: warningPrefix +
              `Error executing tool '${toolId}': ${err.message}. ` +
              `This may be a temporary network issue or the source Bit may be restarting.`,
      }],
      isError: true,
    };
  }
}
```

### 8.3 Auto-Recovery

When a Bit comes back online after being stopped:

1. Bit publishes `bit.started.v1` or `bit.restarted.v1`
2. Tool-orchestrator re-discovers tools (see `handleBitStarted()`)
3. Tools are marked `active` again if they exist and schema matches
4. If schema changed, `tool.updated.v1` is published

This ensures tools automatically recover when Bits restart.

---

## 9. Tool Proxying & Execution

### 9.1 Centralized Execution

**All tool calls route through tool-orchestrator** for:
- **Security**: RBAC enforcement, rate limiting
- **Observability**: Metrics, tracing, audit logs
- **Transformation**: Input/output normalization
- **Reliability**: Retry logic, circuit breaker

### 9.2 Execution Flow

```
┌─────────────┐                              ┌──────────────────┐
│   LLM Bot   │   tool call                  │ Tool-Orchestrator│
│  (Client)   │─────────────────────────────>│   (Proxy)        │
└─────────────┘                              └──────────────────┘
                                                      │
                                                      │ 1. Lookup tool
                                                      │ 2. Check status
                                                      │ 3. Enforce RBAC
                                                      │ 4. Record metrics
                                                      ▼
                                             ┌──────────────────┐
                                             │ MCP Client Mgr   │
                                             └──────────────────┘
                                                      │
                                                      │ MCP call
                                                      ▼
┌─────────────┐                              ┌──────────────────┐
│    Bit      │  tool execution              │   Bit MCP Server │
│  (Origin)   │<─────────────────────────────│   (SSE)          │
└─────────────┘                              └──────────────────┘
```

### 9.3 Metrics Collection

During execution, tool-orchestrator captures:
- **Latency**: Time from request to response
- **Success rate**: Tool executions vs errors
- **Usage patterns**: Which tools are called most
- **Error types**: Network, timeout, validation, execution

Metrics stored using DocumentStore (`tool_metrics` collection):

```typescript
// Record metric using DocumentStore
await this.store.set('tool_metrics', randomUUID(), {
  toolId: tool.id,
  invokedAt: new Date().toISOString(),
  latencyMs: endTime - startTime,
  success: !result.isError,
  errorCode: result.isError ? 'EXECUTION_ERROR' : undefined,
  errorMessage: result.isError ? String(result.content[0]?.text) : undefined,
  userId: context.userId,
  modelId: context.modelId,
  metadata: {
    // Sanitized args/result for debugging
  },
});
```

---

## 10. Sequence Diagrams

### 10.1 Bit Startup & Tool Registration

```
┌────────┐     ┌──────────────┐     ┌──────────────────┐     ┌──────────────┐
│  Bit   │     │  NATS/PubSub │     │ Tool-Orchestrator│     │  PostgreSQL  │
└───┬────┘     └──────┬───────┘     └────────┬─────────┘     └──────┬───────┘
    │                 │                       │                      │
    │ start()         │                       │                      │
    ├─────────────────┤                       │                      │
    │                 │                       │                      │
    │ publish         │                       │                      │
    │ bit.started.v1  │                       │                      │
    ├────────────────>│                       │                      │
    │                 │                       │                      │
    │                 │ subscribe             │                      │
    │                 │ bit.started.v1        │                      │
    │                 ├──────────────────────>│                      │
    │                 │                       │                      │
    │                 │                       │ MCP client connect   │
    │                 │                       ├─────────────────┐    │
    │                 │                       │                 │    │
    │                 │                       │ listTools()     │    │
    │                 │                       │<────────────────┘    │
    │                 │                       │                      │
    │                 │                       │ INSERT tool          │
    │                 │                       ├─────────────────────>│
    │                 │                       │                      │
    │                 │                       │ publish              │
    │                 │                       │ tool.registered.v1   │
    │                 │                       ├────────────────>│    │
    │                 │                       │                 │    │
    │ start heartbeat │                       │                 │    │
    │ timer (30s)     │                       │                 │    │
    ├─────────────────┤                       │                 │    │
    │                 │                       │                 │    │
```

### 10.2 Bit Shutdown & Tool Deprecation

```
┌────────┐     ┌──────────────┐     ┌──────────────────┐     ┌──────────────┐
│  Bit   │     │  NATS/PubSub │     │ Tool-Orchestrator│     │  PostgreSQL  │
└───┬────┘     └──────┬───────┘     └────────┬─────────┘     └──────┬───────┘
    │                 │                       │                      │
    │ SIGTERM         │                       │                      │
    ├─────────────────┤                       │                      │
    │                 │                       │                      │
    │ stop heartbeat  │                       │                      │
    ├─────────────────┤                       │                      │
    │                 │                       │                      │
    │ publish         │                       │                      │
    │ bit.stopped.v1  │                       │                      │
    ├────────────────>│                       │                      │
    │                 │                       │                      │
    │                 │ subscribe             │                      │
    │                 │ bit.stopped.v1        │                      │
    │                 ├──────────────────────>│                      │
    │                 │                       │                      │
    │                 │                       │ UPDATE tools         │
    │                 │                       │ SET status='deprecated'
    │                 │                       ├─────────────────────>│
    │                 │                       │                      │
    │                 │                       │ publish              │
    │                 │                       │ tool.deprecated.v1   │
    │                 │                       ├────────────────>│    │
    │                 │                       │                 │    │
    │ shutdown        │                       │                 │    │
    └─────────────────┘                       │                 │    │
                                               │ (tools remain   │    │
                                               │  registered)    │    │
```

### 10.3 External MCP Server Import

```
┌─────────┐  ┌──────────────┐  ┌──────────────────┐  ┌──────────┐  ┌──────────────┐
│ Brat CLI│  │  NATS/PubSub │  │ Tool-Orchestrator│  │ External │  │  PostgreSQL  │
│         │  │              │  │                  │  │MCP Server│  │              │
└────┬────┘  └──────┬───────┘  └────────┬─────────┘  └─────┬────┘  └──────┬───────┘
     │              │                   │                  │               │
     │ brat tool    │                   │                  │               │
     │ import       │                   │                  │               │
     │ my-server    │                   │                  │               │
     ├──────────────┤                   │                  │               │
     │              │                   │                  │               │
     │ publish      │                   │                  │               │
     │ mcp.import   │                   │                  │               │
     │ .requested.v1│                   │                  │               │
     ├─────────────>│                   │                  │               │
     │              │                   │                  │               │
     │              │ subscribe         │                  │               │
     │              │ mcp.import        │                  │               │
     │              │ .requested.v1     │                  │               │
     │              ├──────────────────>│                  │               │
     │              │                   │                  │               │
     │              │                   │ MCP connect      │               │
     │              │                   ├─────────────────>│               │
     │              │                   │                  │               │
     │              │                   │ listTools()      │               │
     │              │                   │<─────────────────┤               │
     │              │                   │                  │               │
     │              │                   │ INSERT tools     │               │
     │              │                   ├──────────────────────────────────>│
     │              │                   │                  │               │
     │              │                   │ publish          │               │
     │              │                   │ mcp.import       │               │
     │              │                   │ .completed.v1    │               │
     │              │                   ├────────────>│    │               │
     │              │                   │             │    │               │
     │ (optional)   │                   │             │    │               │
     │ wait for     │                   │             │    │               │
     │ completion   │<──────────────────┤             │    │               │
     └──────────────┘                   │             │    │               │
```

### 10.4 Tool Execution with Graceful Degradation

```
┌──────────┐     ┌──────────────────┐     ┌──────────────┐     ┌────────┐
│ LLM Bot  │     │ Tool-Orchestrator│     │  PostgreSQL  │     │  Bit   │
└─────┬────┘     └────────┬─────────┘     └──────┬───────┘     └───┬────┘
      │                   │                       │                 │
      │ callTool(         │                       │                 │
      │   "bit.health"    │                       │                 │
      │ )                 │                       │                 │
      ├──────────────────>│                       │                 │
      │                   │                       │                 │
      │                   │ SELECT tool           │                 │
      │                   │ WHERE id='bit.health' │                 │
      │                   ├──────────────────────>│                 │
      │                   │                       │                 │
      │                   │<──────────────────────┤                 │
      │                   │ (status='active')     │                 │
      │                   │                       │                 │
      │                   │ MCP callTool          │                 │
      │                   ├─────────────────────────────────────────>│
      │                   │                       │                 │
      │                   │<─────────────────────────────────────────┤
      │                   │ (result)              │                 │
      │                   │                       │                 │
      │                   │ INSERT tool_metrics   │                 │
      │                   ├──────────────────────>│                 │
      │                   │                       │                 │
      │<──────────────────┤                       │                 │
      │ (result)          │                       │                 │
      │                   │                       │                 │


      SCENARIO: Bit is down

      │ callTool(         │                       │                 │
      │   "bit.health"    │                       │                 │
      │ )                 │                       │                 │
      ├──────────────────>│                       │                 │
      │                   │                       │                 │
      │                   │ SELECT tool           │                 │
      │                   ├──────────────────────>│                 │
      │                   │<──────────────────────┤                 │
      │                   │ (status='deprecated') │                 │
      │                   │                       │                 │
      │                   │ MCP callTool          │                 X
      │                   ├─────────────────────────────────────────X
      │                   │ (connection failed)   │                 X
      │                   │                       │                 │
      │<──────────────────┤                       │                 │
      │ Error: Bit offline│                       │                 │
      │ (graceful)        │                       │                 │
      └───────────────────┘                       │                 │
```

---

## 11. Migration Path

### 11.1 Sprint 68 → Sprint 69 Transition

**Current State** (Sprint 68):
- Bits self-publish `internal.mcp.registration.v1` on startup
- Tool-orchestrator imports tools via MCP client on registration
- No shutdown events
- No heartbeat mechanism
- Circular import vulnerability (tool-orchestrator imports itself)

**Target State** (Sprint 69):
- Bits publish lifecycle events (`started`, `stopped`, `heartbeat`)
- Tool-orchestrator reacts to lifecycle events
- Tools remain registered when Bits are down
- Heartbeat timeout detection
- Circular import prevented

### 11.2 Backward Compatibility

**Phase 1**: Additive Changes Only
1. Add new lifecycle event topics (don't remove `mcp.registration.v1` yet)
2. Implement new event publishers in `base-server.ts` (gated by feature flag)
3. Implement new event handlers in `tool-orchestrator` (parallel to existing logic)
4. Test dual-path: Old path (mcp.registration.v1) + New path (bit.started.v1)

**Phase 2**: Gradual Migration
1. Enable new lifecycle events via feature flag in staging
2. Monitor both paths for parity
3. Gradually enable in production (canary rollout)

**Phase 3**: Deprecation
1. Mark `mcp.registration.v1` as deprecated
2. Remove old import logic from tool-orchestrator
3. Remove `mcp.registration.v1` publisher from base-server.ts

### 11.3 Feature Flags

```yaml
# architecture.yaml or env

# Enable new bit lifecycle events
ENABLE_BIT_LIFECYCLE_EVENTS: 'true'       # Default: false (Phase 1)

# Enable tool-orchestrator lifecycle event handlers
ENABLE_LIFECYCLE_TOOL_DISCOVERY: 'true'   # Default: false (Phase 1)

# Deprecate old MCP registration path
DEPRECATE_MCP_REGISTRATION_V1: 'false'    # Default: false (Phase 3)
```

---

## 12. Implementation Plan

### 12.1 Sprint 69 Tasks

#### Task 1: Event Schema Definition
- **File**: `src/types/events.ts`
- **Deliverable**: Add all lifecycle event interfaces and topic constants
- **Effort**: S (2-4 hours)

#### Task 2: Bit Lifecycle Event Publishing
- **File**: `src/common/base-server.ts`
- **Deliverable**: Implement `publishBitLifecycleEvent()`, heartbeat timer, modify `start()`/`close()`
- **Effort**: M (4-8 hours)
- **Testing**: Unit tests for event publication, integration test for heartbeat

#### Task 3: Tool Event Publisher
- **File**: `src/apps/tool-orchestrator-service/modules/registry/tool-event-publisher.ts`
- **Deliverable**: Implement `ToolEventPublisher` class
- **Effort**: S (2-4 hours)
- **Testing**: Unit tests for each event type

#### Task 4: Tool-Orchestrator Lifecycle Handlers
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Deliverable**: Implement handlers for `bit.started`, `bit.stopped`, `bit.heartbeat`
- **Effort**: L (8-16 hours)
- **Dependencies**: Uses existing `IDocumentStore` interface (no raw SQL)
- **Testing**: Integration tests for full lifecycle (start → register → stop → deprecate)

#### Task 5: Heartbeat Timeout Detection
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Deliverable**: Background task to detect stale tools
- **Effort**: M (4-8 hours)
- **Testing**: Integration test with mocked heartbeat timeout

#### Task 6: External MCP Import (Dev MCP Tool)
- **File**: `src/apps/dev-mcp/tools/mcp-import.ts`
- **Deliverable**: Implement `mcp.import` MCP tool
- **Effort**: M (4-8 hours)
- **Testing**: Manual testing with real external MCP server

#### Task 7: External MCP Import (Brat CLI)
- **File**: `tools/brat/src/oclif-commands/tool/import.ts`
- **Deliverable**: Implement `brat tool import` command
- **Effort**: M (4-8 hours)
- **Dependencies**: Requires NATS/PubSub publisher in brat CLI
- **Testing**: Manual testing with staging environment

#### Task 8: External MCP Import Handler
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Deliverable**: Handler for `mcp.import.requested.v1`
- **Effort**: M (4-8 hours)
- **Testing**: Integration test with mock MCP server

#### Task 9: Tool Execution with Status Checks
- **File**: `src/apps/tool-orchestrator-service.ts` or `tool-gateway.ts`
- **Deliverable**: Modify execution path to check tool status and handle degradation
- **Effort**: M (4-8 hours)
- **Testing**: Unit tests for each status state

#### Task 10: Circular Import Prevention
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Deliverable**: Add guard in `handleBitStarted()` to skip self
- **Effort**: XS (1 hour)
- **Testing**: Integration test verifying tool-orchestrator doesn't import itself

#### Task 11: Documentation
- **File**: This document + migration guide
- **Deliverable**: Technical architecture (this doc), migration guide for Bit authors
- **Effort**: M (4-8 hours)

#### Task 12: Testing & Validation
- **Deliverable**: End-to-end validation in agent-dev context
- **Effort**: M (4-8 hours)
- **Validation**:
  - Start Bit → tools registered → events published
  - Stop Bit → tools deprecated → graceful degradation
  - Restart Bit → tools reactivated
  - Heartbeat timeout → tools degraded
  - External MCP import → tools registered
  - Tool execution → status checks enforced

### 12.2 Effort Summary

| Task | Effort | Priority |
|------|--------|----------|
| Event Schema Definition | S (2-4h) | P0 |
| Bit Lifecycle Event Publishing | M (4-8h) | P0 |
| Tool Event Publisher | S (2-4h) | P0 |
| Tool-Orchestrator Lifecycle Handlers | L (8-16h) | P0 |
| Heartbeat Timeout Detection | M (4-8h) | P1 |
| External MCP Import (Dev Tool) | M (4-8h) | P1 |
| External MCP Import (Brat CLI) | M (4-8h) | P2 |
| External MCP Import Handler | M (4-8h) | P1 |
| Tool Execution Status Checks | M (4-8h) | P1 |
| Circular Import Prevention | XS (1h) | P0 |
| Documentation | M (4-8h) | P0 |
| Testing & Validation | M (4-8h) | P0 |
| **Total** | **~60-100 hours** | |

### 12.3 Success Criteria

1. ✅ Bits publish lifecycle events on start/stop/heartbeat
2. ✅ Tool-orchestrator automatically discovers tools on `bit.started.v1`
3. ✅ Tools remain registered when Bits are stopped (status=deprecated)
4. ✅ Tools automatically reactivate when Bits restart
5. ✅ Heartbeat timeout detection marks stale tools as degraded
6. ✅ Circular import prevented (tool-orchestrator skips itself)
7. ✅ External MCP servers importable via dev MCP tool
8. ✅ External MCP servers importable via brat CLI
9. ✅ Tool execution enforces status checks (active/degraded/deprecated/inactive)
10. ✅ All tool lifecycle events published (registered/updated/deprecated/removed)
11. ✅ Zero data corruption (no namespace pollution, clean canonical names)
12. ✅ Full deployment validation in agent-dev context

---

## Appendix A: DocumentStore Schema Design

**IMPORTANT**: All data access in this architecture uses the BitBrat `IDocumentStore` interface (vendor-neutral abstraction over PostgreSQL/Firestore). No raw SQL queries are used in application code.

**Benefits**:
- **Vendor-neutral**: Switch between PostgreSQL and Firestore without code changes
- **Type-safe**: TypeScript interfaces ensure consistency
- **Testable**: Easy to mock for unit tests
- **Flexible**: JSONB schema allows adding fields without migrations
- **Battle-tested**: Already used throughout BitBrat (ToolRegistry, ModelRegistry, etc.)

### A.1 Tool Registry Document Schema

**Collection**: `platform_tool_registry`

The existing `ToolRegistryDocument` schema is extended with lifecycle fields in the `data` JSONB field:

```typescript
interface ToolRegistryDocument {
  id: string;                    // Tool ID (primary key)
  canonicalName: string;         // Clean tool name
  displayName?: string;          // Human-readable name
  description: string;
  inputSchema: object;           // JSON Schema
  source: 'mcp' | 'external-mcp' | 'internal';
  originServer?: string;         // Bit or MCP server name
  namespaces: string[];          // e.g., ['persistence']
  sourceMetadata?: ToolSourceMetadata;

  // Lifecycle tracking (JSONB data field)
  data: {
    status: 'active' | 'degraded' | 'deprecated' | 'inactive' | 'removed';
    createdAt: string;           // ISO8601
    lastSeenAt?: string;         // ISO8601 (heartbeat tracking)
    deprecatedAt?: string;       // ISO8601
    deprecatedReason?: string;
    statusReason?: string;       // Why tool is in current status
    replacementToolId?: string;  // Suggested replacement
    [key: string]: any;          // Extensible for future fields
  };

  createdAt: string;
  updatedAt: string;
}
```

**DocumentStore Operations**:

```typescript
// Query active tools
const tools = await store.query<ToolRegistryDocument>('platform_tool_registry', {
  filters: [{
    field: 'data.status',
    operator: '==',
    value: 'active',
  }],
});

// Update tool status (merge preserves other fields)
await store.set('platform_tool_registry', toolId, {
  data: {
    status: 'deprecated',
    deprecatedAt: new Date().toISOString(),
    deprecatedReason: 'Bit stopped',
  },
  updatedAt: new Date().toISOString(),
}, true); // merge=true

// Query tools by namespace
const persistenceTools = await store.query<ToolRegistryDocument>('platform_tool_registry', {
  filters: [{
    field: 'namespaces',
    operator: 'array-contains',
    value: 'persistence',
  }],
});
```

### A.2 Bit Registry Document Schema

**Collection**: `bit_registry`

```typescript
interface BitRegistryDocument {
  bitName: string;               // Bit name (document ID)
  category: 'platform' | 'domain';
  profile: 'core' | 'gateway' | 'llm' | 'mcp-server';
  mcpExposure?: 'platform-only' | 'platform+domain' | 'none';

  // Service discovery
  host: string;
  port: number;
  mcpEndpoint?: string;
  healthEndpoint: string;

  // Lifecycle tracking
  status: 'active' | 'stopped' | 'degraded';
  lastHeartbeatAt: string;       // ISO8601
  startedAt: string;             // ISO8601
  stoppedAt?: string;            // ISO8601

  // Metadata
  metadata?: {
    health?: 'healthy' | 'degraded' | 'unhealthy';
    uptime?: number;             // milliseconds
    toolCount?: number;
    [key: string]: any;
  };

  createdAt?: string;
  updatedAt: string;
}
```

**DocumentStore Operations**:

```typescript
// Store/update Bit metadata
await store.set('bit_registry', bitName, {
  bitName: 'llm-bot',
  category: 'platform',
  profile: 'llm',
  mcpExposure: 'platform-only',
  host: 'llm-bot.bitbrat.local',
  port: 3000,
  mcpEndpoint: 'http://llm-bot:3000/mcp',
  healthEndpoint: 'http://llm-bot:3000/healthz',
  status: 'active',
  lastHeartbeatAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  metadata: {},
  updatedAt: new Date().toISOString(),
});

// Update heartbeat timestamp (merge preserves other fields)
await store.set('bit_registry', bitName, {
  lastHeartbeatAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}, true); // merge=true

// Query all active Bits
const activeBits = await store.query<BitRegistryDocument>('bit_registry', {
  filters: [{
    field: 'status',
    operator: '==',
    value: 'active',
  }],
});
```

### A.3 Tool Execution Metrics Schema

**Collections**: `tool_execution_metrics` (raw data) and `tool_metrics_aggregates` (computed)

#### A.3.1 Tool Execution Metrics (Raw)

**Collection**: `tool_execution_metrics`

Stores every individual tool execution for detailed analysis:

```typescript
interface ToolExecutionMetric {
  id: string;                      // Metric ID (document ID)
  toolId: string;                  // Tool that was executed
  toolStatus: string;              // Tool status at execution time (active, degraded, etc.)
  originServer?: string;           // Source Bit/MCP server
  success: boolean;                // Execution succeeded?
  latencyMs: number;               // Execution time
  errorType?: string;              // Error category (network, schema, timeout, etc.)
  errorMessage?: string;           // Full error message
  timestamp: string;               // ISO8601
  metadata?: {
    userId?: string;               // Who executed the tool
    correlationId?: string;        // Event correlation ID
    [key: string]: any;
  };
}
```

**DocumentStore Operations**:

```typescript
// Record execution metric
await store.set('tool_execution_metrics', randomUUID(), {
  toolId: 'bit.health',
  toolStatus: 'active',
  originServer: 'llm-bot',
  success: true,
  latencyMs: 125,
  timestamp: new Date().toISOString(),
  metadata: {
    userId: 'user-123',
    correlationId: 'evt-456',
  },
});

// Query recent failures for a tool
const failures = await store.query<ToolExecutionMetric>('tool_execution_metrics', {
  filters: [
    { field: 'toolId', operator: '==', value: 'bit.health' },
    { field: 'success', operator: '==', value: false },
    { field: 'timestamp', operator: '>=', value: oneHourAgo },
  ],
});

// Query by error type
const networkErrors = await store.query<ToolExecutionMetric>('tool_execution_metrics', {
  filters: [
    { field: 'toolId', operator: '==', value: 'bit.health' },
    { field: 'errorType', operator: '==', value: 'network' },
  ],
});
```

**Data Retention**: Raw metrics retained for 30 days, then pruned by cleanup job.

#### A.3.2 Tool Metrics Aggregates

**Collection**: `tool_metrics_aggregates`

Stores pre-computed aggregates for fast LLM queries:

```typescript
interface ToolMetricsAggregate {
  toolId: string;                  // Tool ID (document ID)

  // Current metrics (1-hour rolling window)
  current: {
    totalExecutions: number;
    successCount: number;
    failureCount: number;
    errorRate: number;             // 0.0 - 1.0
    avgLatencyMs: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    p99LatencyMs: number;
  };

  // Historic metrics (24-hour buckets)
  historic: {
    date: string;                  // YYYY-MM-DD
    totalExecutions: number;
    successCount: number;
    failureCount: number;
    errorRate: number;
    avgLatencyMs: number;
  }[];

  // Top error types
  errorBreakdown: {
    errorType: string;
    count: number;
    percentage: number;
  }[];

  lastUpdated: string;             // ISO8601
}
```

**DocumentStore Operations**:

```typescript
// Get aggregate for a tool
const aggregate = await store.get<ToolMetricsAggregate>('tool_metrics_aggregates', 'bit.health');

// Query most reliable tools (lowest error rate)
const reliableTools = await store.query<ToolMetricsAggregate>('tool_metrics_aggregates', {
  filters: [
    { field: 'current.errorRate', operator: '<', value: 0.05 }, // <5% error rate
    { field: 'current.totalExecutions', operator: '>=', value: 100 }, // Minimum sample size
  ],
  orderBy: {
    field: 'current.errorRate',
    direction: 'asc',
  },
  limit: 10,
});

// Query fastest tools (lowest p95 latency)
const fastTools = await store.query<ToolMetricsAggregate>('tool_metrics_aggregates', {
  orderBy: {
    field: 'current.p95LatencyMs',
    direction: 'asc',
  },
  limit: 10,
});
```

**Update Strategy**: Aggregates updated asynchronously after each tool execution. Fire-and-forget pattern ensures metrics don't block execution.

**Future Use - LLM Tool Selection**:
```typescript
// LLM queries metrics to choose between equivalent tools
const toolOptions = ['tool.a', 'tool.b', 'tool.c'];
const metrics = await Promise.all(
  toolOptions.map(id => store.get<ToolMetricsAggregate>('tool_metrics_aggregates', id))
);

// Choose tool with lowest error rate + acceptable latency
const bestTool = metrics
  .filter(m => m.current.errorRate < 0.1 && m.current.p95LatencyMs < 1000)
  .sort((a, b) => a.current.errorRate - b.current.errorRate)[0];
```

### A.4 PostgreSQL Backend Implementation

The PostgreSQL DocumentStore backend stores all documents in JSONB format:

```sql
-- Generic document table structure (created by DocumentStore)
CREATE TABLE IF NOT EXISTS platform_tool_registry (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- GIN index for JSONB queries (auto-created by DocumentStore)
CREATE INDEX IF NOT EXISTS idx_platform_tool_registry_data_gin
  ON platform_tool_registry USING GIN (data);

-- Specific indexes for common queries
CREATE INDEX IF NOT EXISTS idx_platform_tool_registry_status
  ON platform_tool_registry ((data->>'status'));

CREATE INDEX IF NOT EXISTS idx_platform_tool_registry_origin_server
  ON platform_tool_registry ((data->>'originServer'));

CREATE INDEX IF NOT EXISTS idx_platform_tool_registry_namespaces
  ON platform_tool_registry USING GIN ((data->'namespaces'));
```

**Benefits of DocumentStore**:
1. **Vendor-neutral**: Works with PostgreSQL or Firestore
2. **Flexible schema**: JSONB allows adding fields without migrations
3. **Type-safe**: TypeScript interfaces ensure consistency
4. **Queryable**: GIN indexes make JSONB queries fast
5. **Atomic updates**: `merge` parameter enables partial updates

---

## Appendix B: Configuration Reference

### B.1 Environment Variables

**Note**: BitBrat uses a manifest-based feature flag system (`src/common/feature-flags.manifest.json`) for boolean flags. The boolean flags below should be added to the manifest during implementation. See `planning/sprint-69-jgzfwu/coherence-analysis.md` Section 6 for recommended manifest entries.

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `BIT_HEARTBEAT_INTERVAL_MS` | Config | `30000` (30s) | How often Bit publishes heartbeat |
| `BIT_HEARTBEAT_TIMEOUT_MS` | Config | `90000` (90s) | Heartbeat timeout threshold |
| `HEARTBEAT_CHECK_INTERVAL_MS` | Config | `60000` (60s) | How often orchestrator checks for stale tools |
| `ENABLE_BIT_LIFECYCLE_EVENTS` | Flag | `false` | Enable new lifecycle event publishing (manifest: `bit.lifecycle.events.enabled`) |
| `ENABLE_LIFECYCLE_TOOL_DISCOVERY` | Flag | `false` | Enable lifecycle-based tool discovery (manifest: `tool.lifecycle.discovery.enabled`) |
| `DEPRECATE_MCP_REGISTRATION_V1` | Flag | `false` | Deprecate old registration path (manifest: `mcp.registration.v1.deprecated`) |

### B.2 Architecture.yaml Example

```yaml
services:
  tool-orchestrator:
    profile: core
    category: platform
    mcp:
      exposure: platform-only
    env:
      - BIT_HEARTBEAT_TIMEOUT_MS=90000
      - HEARTBEAT_CHECK_INTERVAL_MS=60000
      - ENABLE_LIFECYCLE_TOOL_DISCOVERY=true

  llm-bot:
    profile: llm
    category: platform
    mcp:
      exposure: platform-only
    env:
      - BIT_HEARTBEAT_INTERVAL_MS=30000
      - ENABLE_BIT_LIFECYCLE_EVENTS=true
```

---

## Conclusion

This architecture eliminates the dual-registration complexity identified in Sprint 68 by establishing event-driven synchronization between Bits and the tool-orchestrator. The design ensures:

1. **Single source of truth**: Tool definitions owned by originating Bit/MCP server
2. **No circular imports**: Tool-orchestrator skips its own lifecycle events
3. **Graceful degradation**: Tools remain registered when Bits are down
4. **Unified import process**: External MCP servers follow same event-driven pattern
5. **Full observability**: All lifecycle transitions publish events
6. **Vendor-neutral persistence**: All data access uses `IDocumentStore` interface

**Key Architectural Decisions**:
- **DocumentStore-first**: All persistence uses `IDocumentStore` interface (no raw SQL)
- **Event-driven**: Bits publish lifecycle events; tool-orchestrator reacts
- **Batch operations**: Use `store.batch()` for efficient multi-document updates
- **Merge updates**: Use `merge=true` to preserve fields during partial updates
- **JSONB flexibility**: Store lifecycle metadata in `data` field for schema evolution

The migration path is backward-compatible with the current MCP registration system, allowing gradual rollout via feature flags.

**Next Steps**: Review this architecture, refine event schemas, and begin implementation in Sprint 69.
