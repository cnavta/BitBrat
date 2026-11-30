# Event-Driven Tool Lifecycle - Implementation Plan

**Architecture Document**: planning/sprint-69-jgzfwu/technical-architecture.md
**Total Estimated Effort**: 60-100 hours
**Number of Sprints**: 3 (Foundation → Reliability → Extensibility)
**Created**: 2026-11-30

---

## Overview

This implementation plan breaks down the Event-Driven Tool Lifecycle Architecture (Sprint 69) into three focused sprints, each delivering a cohesive, testable feature set. The sprints follow a natural progression:

1. **Sprint 70 - Foundation**: Core event-driven discovery (Bit lifecycle → tool registration)
2. **Sprint 71 - Reliability**: Heartbeat, graceful degradation, observability
3. **Sprint 72 - Extensibility**: External MCP server import

Each sprint is independently deployable and includes end-to-end validation in agent-dev contexts.

---

## Sprint 70: Foundation - Core Event-Driven Discovery

**Goal**: Establish event-driven synchronization between Bits and tool-orchestrator, eliminating dual-registration complexity discovered in Sprint 68.

**Estimated Effort**: 20-35 hours

**Branch**: `feature/sprint-70-event-driven-discovery`

### Deliverables

1. ✅ Bits publish lifecycle events (`bit.started.v1`, `bit.stopped.v1`)
2. ✅ Tool-orchestrator automatically discovers tools on `bit.started.v1`
3. ✅ Circular import prevention (tool-orchestrator skips itself)
4. ✅ Tools deprecated on `bit.stopped.v1`
5. ✅ Feature flags for gradual rollout

### Tasks

#### Task 1: Event Schema Definition
- **File**: `src/types/events.ts`
- **Description**: Add bit lifecycle event interfaces and topic constants
- **Deliverables**:
  - `BitLifecycleEventV1` base interface
  - `BitStartedEventV1`, `BitStoppedEventV1`, `BitRestartedEventV1` interfaces
  - Topic constants: `INTERNAL_BIT_STARTED_V1`, `INTERNAL_BIT_STOPPED_V1`, `INTERNAL_BIT_RESTARTED_V1`
- **Effort**: 2-4 hours
- **Priority**: P0
- **Validation**:
  - TypeScript compiles without errors
  - Interfaces match technical architecture spec

#### Task 2: Bit Lifecycle Event Publishing
- **File**: `src/common/base-server.ts`
- **Description**: Implement lifecycle event publishing in Bit base class
- **Deliverables**:
  - `publishBitLifecycleEvent()` private method
  - Modify `start()` to publish `bit.started.v1` or `bit.restarted.v1`
  - Modify `close()` to publish `bit.stopped.v1`
  - Feature flag: `ENABLE_BIT_LIFECYCLE_EVENTS` (default: false)
- **Effort**: 4-8 hours
- **Priority**: P0
- **Dependencies**: Task 1 (event schemas)
- **Testing**:
  - Unit tests: Verify events published on start/stop
  - Integration test: Deploy service to agent-dev, verify events appear in NATS
- **Validation**:
  ```bash
  # Deploy to agent-dev
  agent_dev.provision({ name: "agent-dev-sprint-70-test" })
  bit deploy llm-bot --context agent-dev-sprint-70-test

  # Verify events published
  # Subscribe to internal.bit.started.v1 and check payload
  ```

#### Task 3: Circular Import Prevention
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Add self-import guard in bit.started handler
- **Deliverable**: Guard condition before tool discovery
- **Effort**: 1 hour
- **Priority**: P0
- **Code**:
  ```typescript
  private async handleBitStarted(event: BitStartedEventV1): Promise<void> {
    // Guard: Don't import tools from ourselves
    if (event.bitName === this.serviceName) {
      this.getLogger().debug('bit_lifecycle.skipping_self', { bitName: event.bitName });
      return;
    }
    // ... rest of handler
  }
  ```
- **Testing**:
  - Integration test: Verify tool-orchestrator doesn't import its own tools
  - Check registry after tool-orchestrator restart (should not duplicate tools)

#### Task 4: Tool-Orchestrator Bit Lifecycle Handlers
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Implement handlers for `bit.started.v1` and `bit.stopped.v1`
- **Deliverables**:
  - Subscribe to `internal.bit.started.v1` topic
  - `handleBitStarted()`: Store bit metadata in DocumentStore, discover tools via MCP
  - Subscribe to `internal.bit.stopped.v1` topic
  - `handleBitStopped()`: Update tool status to `deprecated`
  - Feature flag: `ENABLE_LIFECYCLE_TOOL_DISCOVERY` (default: false)
- **Effort**: 8-16 hours
- **Priority**: P0
- **Dependencies**: Task 1, Task 2, Task 3
- **Implementation Notes**:
  - Use `IDocumentStore` interface for all persistence
  - Create `bit_registry` collection if needed
  - Reuse existing `discoverAndRegisterTools()` method
  - Use batch operations for updating multiple tools
- **Testing**:
  - Integration test: Start Bit → verify tools registered
  - Integration test: Stop Bit → verify tools marked deprecated
  - Unit test: Mock DocumentStore, verify correct operations called
- **Validation**:
  ```bash
  # Deploy tool-orchestrator with feature flag
  ENABLE_LIFECYCLE_TOOL_DISCOVERY=true bit deploy tool-orchestrator --context agent-dev-sprint-70-test

  # Start a Bit
  bit deploy sentiment-analyzer --context agent-dev-sprint-70-test

  # Verify tools registered
  fleet.info({ bit: "tool-orchestrator", context: "agent-dev-sprint-70-test" })
  # Check tool registry for sentiment-analyzer tools

  # Stop Bit
  bit stop sentiment-analyzer --context agent-dev-sprint-70-test

  # Verify tools deprecated
  # Query platform_tool_registry for status='deprecated'
  ```

#### Task 5: Backward Compatibility with MCP Registration v1
- **File**: `src/common/base-server.ts`, `src/apps/tool-orchestrator-service.ts`
- **Description**: Ensure new lifecycle events run in parallel with existing `internal.mcp.registration.v1`
- **Deliverable**: Dual-path support (old + new)
- **Effort**: 2-4 hours
- **Priority**: P0
- **Code Changes**:
  - `base-server.ts`: Keep existing `publishRegistration()` call
  - `tool-orchestrator.ts`: Handle both `mcp.registration.v1` and `bit.started.v1` in parallel
- **Testing**:
  - Integration test: Verify tools registered via both paths
  - Compare tool counts between old path and new path (should match)

#### Task 6: Documentation - Sprint 70
- **File**: `planning/sprint-70-event-driven-discovery/README.md`
- **Description**: Document Sprint 70 deliverables, testing, and deployment
- **Deliverables**:
  - Sprint summary
  - Feature flag configuration guide
  - Testing procedures
  - Rollback procedure
- **Effort**: 2-4 hours
- **Priority**: P0

#### Task 7: End-to-End Validation
- **Description**: Full lifecycle test in agent-dev context
- **Effort**: 4-8 hours
- **Priority**: P0
- **Test Scenarios**:
  1. **Fresh deployment**: Deploy tool-orchestrator → deploy 3 Bits → verify all tools registered
  2. **Restart**: Restart Bit → verify `bit.restarted.v1` published, tools re-registered
  3. **Shutdown**: Stop Bit → verify tools deprecated, execution fails gracefully
  4. **Circular import**: Verify tool-orchestrator doesn't import itself
  5. **Dual-path parity**: Compare tool counts between old and new registration paths
- **Validation Criteria**:
  - Zero data corruption (no namespace pollution)
  - Clean canonical names for all tools
  - Circular import prevented (no tool-orchestrator self-import)
  - Tools remain registered after Bit shutdown
- **Commands**:
  ```bash
  # Provision agent-dev
  agent_dev.provision({ name: "agent-dev-sprint-70-validation" })

  # Deploy full stack
  bit deploy --all --context agent-dev-sprint-70-validation

  # Run validation tests
  npm test -- --testPathPattern=sprint-70

  # Manual verification
  fleet.info({ bit: "tool-orchestrator", context: "agent-dev-sprint-70-validation" })

  # Clean up
  agent_dev.destroy({ name: "agent-dev-sprint-70-validation", confirm: true })
  ```

### Success Criteria

- [ ] Bits publish `bit.started.v1` and `bit.stopped.v1` events
- [ ] Tool-orchestrator discovers tools automatically on `bit.started.v1`
- [ ] Circular import prevented (tool-orchestrator skips itself)
- [ ] Tools deprecated on `bit.stopped.v1`
- [ ] Feature flags work correctly (`ENABLE_BIT_LIFECYCLE_EVENTS`, `ENABLE_LIFECYCLE_TOOL_DISCOVERY`)
- [ ] Backward compatibility maintained (old `mcp.registration.v1` path still works)
- [ ] Zero data corruption in agent-dev validation
- [ ] All integration tests passing

### Dependencies

- None (this is the foundation sprint)

### Risks

1. **Risk**: Dual-path may cause duplicate tool registrations
   **Mitigation**: Use tool ID as deduplication key; upsert instead of insert

2. **Risk**: Event delivery failures cause tools not to register
   **Mitigation**: Fail-open design; log errors but don't block Bit startup

3. **Risk**: Performance impact from event publishing
   **Mitigation**: Events published asynchronously (non-blocking)

---

## Sprint 71: Reliability - Heartbeat & Graceful Degradation

**Goal**: Make the event-driven tool lifecycle resilient to failures with heartbeat monitoring, graceful degradation, and full observability via tool lifecycle events.

**Estimated Effort**: 24-40 hours

**Branch**: `feature/sprint-71-tool-lifecycle-reliability`

### Deliverables

1. ✅ Bits publish periodic heartbeat events (`bit.heartbeat.v1`)
2. ✅ Tool-orchestrator detects stale tools and marks them as `degraded`
3. ✅ Tool execution enforces status checks (active/degraded/deprecated/inactive)
4. ✅ Tool lifecycle events published (registered/updated/deprecated/removed)
5. ✅ Tool execution metrics tracked (success/failure rates, latency, error patterns)
6. ✅ Current and historic error rates calculated for LLM-driven tool selection
7. ✅ Full observability: All state transitions logged and event-driven

### Tasks

#### Task 1: Heartbeat Event Schema
- **File**: `src/types/events.ts`
- **Description**: Add heartbeat event interface
- **Deliverables**:
  - `BitHeartbeatEventV1` interface
  - Topic constant: `INTERNAL_BIT_HEARTBEAT_V1`
- **Effort**: 1 hour
- **Priority**: P0

#### Task 2: Bit Heartbeat Publishing
- **File**: `src/common/base-server.ts`
- **Description**: Implement periodic heartbeat timer
- **Deliverables**:
  - Start `setInterval()` timer after Bit starts
  - Publish `bit.heartbeat.v1` every 30 seconds (configurable via `BIT_HEARTBEAT_INTERVAL_MS`)
  - Clear timer on shutdown
- **Effort**: 2-4 hours
- **Priority**: P0
- **Code**:
  ```typescript
  private heartbeatInterval?: NodeJS.Timeout;

  async start(port: number, host = '0.0.0.0'): Promise<void> {
    // ... existing start logic

    // Start heartbeat (if lifecycle events enabled)
    if (this.getConfig('ENABLE_BIT_LIFECYCLE_EVENTS', { required: false }) === 'true') {
      const intervalMs = parseInt(
        this.getConfig('BIT_HEARTBEAT_INTERVAL_MS', { required: false }) || '30000'
      );
      this.heartbeatInterval = setInterval(() => {
        this.publishBitLifecycleEvent('heartbeat').catch(err => {
          this.logger.warn('heartbeat_publish_failed', { error: err.message });
        });
      }, intervalMs);
    }
  }

  async close(): Promise<void> {
    // Clear heartbeat timer
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }

    // ... existing close logic
  }
  ```
- **Testing**:
  - Integration test: Deploy Bit, verify heartbeats published at correct interval
  - Unit test: Mock timer, verify heartbeat logic

#### Task 3: Heartbeat Handler in Tool-Orchestrator
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Handle `bit.heartbeat.v1` events
- **Deliverables**:
  - Subscribe to `internal.bit.heartbeat.v1`
  - `handleBitHeartbeat()`: Update `lastHeartbeatAt` timestamp in bit registry
  - Update `lastSeenAt` timestamp for all tools from that Bit
  - Use DocumentStore batch operations for efficiency
- **Effort**: 4-8 hours
- **Priority**: P1
- **Testing**:
  - Integration test: Verify heartbeat updates timestamps
  - Unit test: Verify batch operations called correctly

#### Task 4: Heartbeat Timeout Detection
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Background task to detect stale tools
- **Deliverables**:
  - Start background task on tool-orchestrator startup
  - Every 60 seconds (configurable via `HEARTBEAT_CHECK_INTERVAL_MS`):
    - Query tools where `lastSeenAt < (now - BIT_HEARTBEAT_TIMEOUT_MS)`
    - Mark tools as `degraded` with status reason "Heartbeat timeout"
  - Use DocumentStore batch operations
- **Effort**: 4-8 hours
- **Priority**: P1
- **Code**:
  ```typescript
  private async startHeartbeatMonitor(): Promise<void> {
    const checkIntervalMs = parseInt(
      this.getConfig('HEARTBEAT_CHECK_INTERVAL_MS', { required: false }) || '60000'
    );
    const timeoutMs = parseInt(
      this.getConfig('BIT_HEARTBEAT_TIMEOUT_MS', { required: false }) || '90000'
    );

    setInterval(async () => {
      try {
        await this.detectStaleTools(timeoutMs);
      } catch (err) {
        this.logger.error('heartbeat_monitor_failed', { error: err });
      }
    }, checkIntervalMs);
  }

  private async detectStaleTools(timeoutMs: number): Promise<void> {
    const thresholdTime = new Date(Date.now() - timeoutMs).toISOString();

    // Query all tools with lastSeenAt < threshold
    const staleTools = await this.store.query<ToolRegistryDocument>(
      'platform_tool_registry',
      {
        filters: [
          { field: 'data.status', operator: '==', value: 'active' },
          { field: 'data.lastSeenAt', operator: '<', value: thresholdTime },
        ],
      }
    );

    if (staleTools.length === 0) return;

    this.logger.warn('stale_tools_detected', { count: staleTools.length });

    // Batch update to degraded status
    const batchOps: BatchOperation[] = staleTools.map(tool => ({
      type: 'set',
      collection: 'platform_tool_registry',
      id: tool.id,
      data: {
        data: {
          status: 'degraded',
          statusReason: 'Heartbeat timeout',
        },
        updatedAt: new Date().toISOString(),
      },
      merge: true,
    }));

    await this.store.batch(batchOps);
  }
  ```
- **Testing**:
  - Integration test: Stop Bit (no shutdown event), wait 90s, verify tools marked degraded
  - Unit test: Mock DocumentStore, verify query and batch operations

#### Task 5: Tool Event Publisher
- **File**: `src/apps/tool-orchestrator-service/modules/registry/tool-event-publisher.ts`
- **Description**: Publish tool lifecycle events
- **Deliverables**:
  - `ToolEventPublisher` class
  - Methods: `publishRegistered()`, `publishUpdated()`, `publishDeprecated()`, `publishRemoved()`
  - Event schemas in `src/types/events.ts`
- **Effort**: 2-4 hours
- **Priority**: P0
- **Testing**:
  - Unit test: Verify each event type published correctly
  - Integration test: Register tool, verify `tool.registered.v1` event published

#### Task 6: Tool Execution Status Checks
- **File**: `src/apps/tool-orchestrator-service.ts` or `src/apps/tool-gateway.ts`
- **Description**: Enforce status checks during tool execution
- **Deliverables**:
  - Before executing tool: Query tool status from DocumentStore
  - If `active`: Execute normally
  - If `degraded`: Log warning, attempt execution (may fail)
  - If `deprecated` or `inactive`: Return error with graceful message
  - If `removed`: Return "Tool not found" error
- **Effort**: 4-8 hours
- **Priority**: P1
- **Code**:
  ```typescript
  async executeTool(toolId: string, args: any): Promise<ToolResult> {
    // Query tool status
    const tool = await this.store.get<ToolRegistryDocument>(
      'platform_tool_registry',
      toolId
    );

    if (!tool) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Tool not found' }],
      };
    }

    // Check status
    switch (tool.data.status) {
      case 'active':
        // Execute normally
        break;

      case 'degraded':
        this.logger.warn('executing_degraded_tool', { toolId, reason: tool.data.statusReason });
        // Attempt execution (may fail)
        break;

      case 'deprecated':
        return {
          isError: true,
          content: [{
            type: 'text',
            text: `Tool "${toolId}" is deprecated: ${tool.data.deprecatedReason}. ` +
                  `Please use "${tool.data.replacementToolId}" instead.`,
          }],
        };

      case 'inactive':
      case 'removed':
        return {
          isError: true,
          content: [{
            type: 'text',
            text: `Tool "${toolId}" is no longer available.`,
          }],
        };
    }

    // Execute tool via MCP client
    return await this.mcpClient.callTool(toolId, args);
  }
  ```
- **Testing**:
  - Unit test: Each status state returns expected result
  - Integration test: Execute tool in each state, verify behavior

#### Task 7: Tool Execution Metrics Tracking
- **File**: `src/apps/tool-orchestrator-service/modules/metrics/tool-metrics-tracker.ts`
- **Description**: Track tool execution metrics (success/failure rates, latency, error patterns)
- **Deliverables**:
  - `ToolMetricsTracker` class
  - DocumentStore schema for `tool_execution_metrics` collection
  - Record metrics on every tool execution:
    - Success/failure status
    - Execution latency (ms)
    - Error type/message
    - Timestamp
    - Tool ID, tool status, origin server
  - Aggregate metrics calculation:
    - Current error rate (rolling 1-hour window)
    - Historic error rate (24-hour buckets)
    - P50/P95/P99 latency
    - Total execution count
  - **Future use**: LLM can query metrics to make intelligent tool selection decisions
- **Effort**: 4-8 hours
- **Priority**: P1
- **Code**:
  ```typescript
  // src/apps/tool-orchestrator-service/modules/metrics/tool-metrics-tracker.ts
  import { IDocumentStore } from '../../../../common/persistence/interfaces';
  import { randomUUID } from 'crypto';

  export interface ToolExecutionMetric {
    id: string;                      // Metric ID
    toolId: string;                  // Tool that was executed
    toolStatus: string;              // Tool status at execution time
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

  export interface ToolMetricsAggregate {
    toolId: string;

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

  export class ToolMetricsTracker {
    constructor(private store: IDocumentStore) {}

    /**
     * Record a tool execution metric
     */
    async recordExecution(metric: Omit<ToolExecutionMetric, 'id' | 'timestamp'>): Promise<void> {
      const doc: ToolExecutionMetric = {
        ...metric,
        id: randomUUID(),
        timestamp: new Date().toISOString(),
      };

      await this.store.set('tool_execution_metrics', doc.id, doc);

      // Trigger async aggregation update (don't await)
      this.updateAggregates(metric.toolId).catch(err => {
        console.error('Failed to update aggregates', err);
      });
    }

    /**
     * Get current error rate for a tool (1-hour rolling window)
     */
    async getCurrentErrorRate(toolId: string): Promise<number> {
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

      const recentMetrics = await this.store.query<ToolExecutionMetric>(
        'tool_execution_metrics',
        {
          filters: [
            { field: 'toolId', operator: '==', value: toolId },
            { field: 'timestamp', operator: '>=', value: oneHourAgo },
          ],
        }
      );

      if (recentMetrics.length === 0) return 0;

      const failureCount = recentMetrics.filter(m => !m.success).length;
      return failureCount / recentMetrics.length;
    }

    /**
     * Get historic error rate for a tool (24-hour buckets)
     */
    async getHistoricErrorRates(toolId: string, days = 7): Promise<{ date: string; errorRate: number }[]> {
      const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const metrics = await this.store.query<ToolExecutionMetric>(
        'tool_execution_metrics',
        {
          filters: [
            { field: 'toolId', operator: '==', value: toolId },
            { field: 'timestamp', operator: '>=', value: startDate.toISOString() },
          ],
        }
      );

      // Group by day
      const byDay = new Map<string, { total: number; failures: number }>();

      for (const metric of metrics) {
        const date = metric.timestamp.split('T')[0]; // YYYY-MM-DD
        const stats = byDay.get(date) || { total: 0, failures: 0 };
        stats.total++;
        if (!metric.success) stats.failures++;
        byDay.set(date, stats);
      }

      return Array.from(byDay.entries()).map(([date, stats]) => ({
        date,
        errorRate: stats.failures / stats.total,
      }));
    }

    /**
     * Get full metrics aggregate for a tool
     */
    async getMetricsAggregate(toolId: string): Promise<ToolMetricsAggregate | null> {
      return await this.store.get<ToolMetricsAggregate>('tool_metrics_aggregates', toolId);
    }

    /**
     * Update aggregated metrics for a tool (async, runs after each execution)
     */
    private async updateAggregates(toolId: string): Promise<void> {
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

      // Get recent metrics (1 hour)
      const recentMetrics = await this.store.query<ToolExecutionMetric>(
        'tool_execution_metrics',
        {
          filters: [
            { field: 'toolId', operator: '==', value: toolId },
            { field: 'timestamp', operator: '>=', value: oneHourAgo },
          ],
        }
      );

      // Get historic metrics (7 days)
      const historicMetrics = await this.store.query<ToolExecutionMetric>(
        'tool_execution_metrics',
        {
          filters: [
            { field: 'toolId', operator: '==', value: toolId },
            { field: 'timestamp', operator: '>=', value: sevenDaysAgo },
          ],
        }
      );

      // Calculate current metrics
      const successCount = recentMetrics.filter(m => m.success).length;
      const failureCount = recentMetrics.filter(m => !m.success).length;
      const latencies = recentMetrics.map(m => m.latencyMs).sort((a, b) => a - b);

      const current = {
        totalExecutions: recentMetrics.length,
        successCount,
        failureCount,
        errorRate: recentMetrics.length > 0 ? failureCount / recentMetrics.length : 0,
        avgLatencyMs: latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0,
        p50LatencyMs: latencies[Math.floor(latencies.length * 0.5)] || 0,
        p95LatencyMs: latencies[Math.floor(latencies.length * 0.95)] || 0,
        p99LatencyMs: latencies[Math.floor(latencies.length * 0.99)] || 0,
      };

      // Calculate historic metrics (by day)
      const byDay = new Map<string, ToolExecutionMetric[]>();
      for (const metric of historicMetrics) {
        const date = metric.timestamp.split('T')[0];
        const dayMetrics = byDay.get(date) || [];
        dayMetrics.push(metric);
        byDay.set(date, dayMetrics);
      }

      const historic = Array.from(byDay.entries()).map(([date, dayMetrics]) => {
        const daySuccessCount = dayMetrics.filter(m => m.success).length;
        const dayFailureCount = dayMetrics.filter(m => !m.success).length;
        const dayLatencies = dayMetrics.map(m => m.latencyMs);

        return {
          date,
          totalExecutions: dayMetrics.length,
          successCount: daySuccessCount,
          failureCount: dayFailureCount,
          errorRate: dayMetrics.length > 0 ? dayFailureCount / dayMetrics.length : 0,
          avgLatencyMs: dayLatencies.reduce((a, b) => a + b, 0) / dayLatencies.length,
        };
      });

      // Calculate error breakdown
      const errorCounts = new Map<string, number>();
      for (const metric of recentMetrics) {
        if (!metric.success && metric.errorType) {
          errorCounts.set(metric.errorType, (errorCounts.get(metric.errorType) || 0) + 1);
        }
      }

      const errorBreakdown = Array.from(errorCounts.entries())
        .map(([errorType, count]) => ({
          errorType,
          count,
          percentage: failureCount > 0 ? count / failureCount : 0,
        }))
        .sort((a, b) => b.count - a.count);

      // Store aggregate
      const aggregate: ToolMetricsAggregate = {
        toolId,
        current,
        historic,
        errorBreakdown,
        lastUpdated: new Date().toISOString(),
      };

      await this.store.set('tool_metrics_aggregates', toolId, aggregate);
    }
  }
  ```
- **Testing**:
  - Unit test: Record metrics, verify stored correctly
  - Unit test: Calculate error rates, verify math
  - Integration test: Execute tool 100 times, verify aggregates correct
- **Validation**:
  ```bash
  # Execute tool multiple times with varying success/failure
  # Query tool_metrics_aggregates collection
  # Verify current and historic error rates calculated correctly
  ```

#### Task 8: Integration of Metrics into Tool Execution
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Record metrics on every tool execution
- **Deliverables**:
  - Modify `executeTool()` to record metrics before returning
  - Capture: success/failure, latency, error type/message
  - Fire-and-forget metrics recording (don't block execution)
- **Effort**: 2-4 hours
- **Priority**: P1
- **Dependencies**: Task 7 (ToolMetricsTracker)
- **Code**:
  ```typescript
  async executeTool(toolId: string, args: any, extra: any): Promise<ToolResult> {
    const startTime = Date.now();
    let success = false;
    let errorType: string | undefined;
    let errorMessage: string | undefined;

    try {
      // ... existing execution logic (status checks, MCP call)
      const result = await this.mcpClient.callTool(toolId, args);
      success = !result.isError;

      if (result.isError) {
        errorType = this.categorizeError(result);
        errorMessage = result.content[0]?.text;
      }

      return result;

    } catch (err: any) {
      success = false;
      errorType = this.categorizeError(err);
      errorMessage = err.message;
      throw err;

    } finally {
      const latencyMs = Date.now() - startTime;

      // Record metrics (fire-and-forget, don't await)
      this.metricsTracker.recordExecution({
        toolId,
        toolStatus: tool?.data?.status || 'unknown',
        originServer: tool?.originServer,
        success,
        latencyMs,
        errorType,
        errorMessage,
        metadata: {
          userId: extra.userId,
          correlationId: extra.correlationId,
        },
      }).catch(err => {
        this.logger.warn('metrics_recording_failed', { error: err.message });
      });
    }
  }

  private categorizeError(error: any): string {
    // Categorize errors into types for aggregation
    if (error.message?.includes('ECONNREFUSED')) return 'network';
    if (error.message?.includes('timeout')) return 'timeout';
    if (error.message?.includes('schema')) return 'schema_validation';
    if (error.message?.includes('permission')) return 'permission_denied';
    if (error.isError && error.content[0]?.text?.includes('deprecated')) return 'tool_deprecated';
    return 'unknown';
  }
  ```
- **Testing**:
  - Integration test: Execute tool, verify metrics recorded
  - Integration test: Execute failing tool, verify error categorized correctly

#### Task 9: Integration of Tool Events into Handlers
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Publish tool events from lifecycle handlers
- **Deliverables**:
  - `handleBitStarted()`: Publish `tool.registered.v1` for each tool discovered
  - `handleBitStopped()`: Publish `tool.deprecated.v1` for each tool deprecated
  - Heartbeat timeout detection: Publish `tool.updated.v1` when status changes to degraded
- **Effort**: 2-4 hours
- **Priority**: P1
- **Dependencies**: Task 5 (ToolEventPublisher)

#### Task 10: Documentation - Sprint 71
- **File**: `planning/sprint-71-tool-lifecycle-reliability/README.md`
- **Description**: Document heartbeat mechanism, graceful degradation, tool events, and metrics tracking
- **Deliverables**:
  - Heartbeat configuration guide
  - Tool status state machine diagram
  - Metrics schema documentation
  - How to query metrics for LLM-driven tool selection (future use)
- **Effort**: 2-4 hours
- **Priority**: P0

#### Task 11: End-to-End Validation
- **Description**: Full reliability testing in agent-dev context
- **Effort**: 4-8 hours
- **Priority**: P0
- **Test Scenarios**:
  1. **Heartbeat happy path**: Deploy Bit → verify heartbeats published → verify timestamps updated
  2. **Heartbeat timeout**: Deploy Bit → stop container (crash) → wait 90s → verify tools degraded
  3. **Tool execution - active**: Execute tool with status=active → verify success
  4. **Tool execution - degraded**: Mark tool degraded → execute → verify warning logged
  5. **Tool execution - deprecated**: Mark tool deprecated → execute → verify graceful error
  6. **Tool events**: Register tool → verify `tool.registered.v1` published
  7. **Recovery**: Restart crashed Bit → verify tools reactivated
  8. **Metrics tracking**: Execute tool 50 times (40 success, 10 failure) → verify:
     - `tool_execution_metrics` collection has 50 records
     - `tool_metrics_aggregates` shows 20% error rate (10/50)
     - Historic metrics grouped by day
     - Error breakdown by error type
     - Latency percentiles calculated correctly

### Success Criteria

- [ ] Heartbeat events published every 30 seconds
- [ ] Stale tools detected and marked degraded after 90-second timeout
- [ ] Tool execution enforces status checks
- [ ] Tool lifecycle events published for all state transitions
- [ ] Graceful degradation: Deprecated tools return helpful error messages
- [ ] Tool execution metrics recorded on every execution
- [ ] Current error rate calculated correctly (1-hour rolling window)
- [ ] Historic error rates calculated correctly (24-hour buckets)
- [ ] Error categorization working (network, timeout, schema, etc.)
- [ ] Metrics aggregation runs asynchronously (doesn't block execution)
- [ ] All integration tests passing

### Dependencies

- Sprint 70 (Foundation) must be complete

### Risks

1. **Risk**: Heartbeat timeout too aggressive, causes false positives
   **Mitigation**: Make timeout configurable (default 90s, can increase to 180s)

2. **Risk**: Background task performance impact
   **Mitigation**: Query optimization, limit batch size, make interval configurable

---

## Sprint 72: Extensibility - External MCP Import

**Goal**: Enable importing tools from external MCP servers (e.g., community MCP servers, third-party services) using the same event-driven pattern as internal Bits.

**Estimated Effort**: 24-40 hours

**Branch**: `feature/sprint-72-external-mcp-import`

### Deliverables

1. ✅ Dev MCP tool for importing external MCP servers
2. ✅ Brat CLI command: `npm run brat -- tool import <url>`
3. ✅ Tool-orchestrator handler for `mcp.import.requested.v1`
4. ✅ Support for selective tool import (import only named tools)
5. ✅ Full documentation and migration guide

### Tasks

#### Task 1: External MCP Import Event Schemas
- **File**: `src/types/events.ts`
- **Description**: Add MCP import event interfaces
- **Deliverables**:
  - `McpImportRequestedEventV1` interface
  - `McpImportCompletedEventV1` interface
  - `McpImportFailedEventV1` interface
  - Topic constants
- **Effort**: 1-2 hours
- **Priority**: P0

#### Task 2: External MCP Import Handler
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Handle `mcp.import.requested.v1` events
- **Deliverables**:
  - Subscribe to `internal.mcp.import.requested.v1`
  - `handleMcpImportRequested()`: Connect to external MCP server, discover tools
  - Support `toolFilter` parameter (import only specified tools)
  - Publish `mcp.import.completed.v1` on success
  - Publish `mcp.import.failed.v1` on failure
- **Effort**: 8-16 hours
- **Priority**: P1
- **Code**:
  ```typescript
  private async handleMcpImportRequested(
    event: McpImportRequestedEventV1
  ): Promise<void> {
    this.logger.info('mcp_import.requested', {
      url: event.url,
      toolFilter: event.toolFilter,
      requestedBy: event.requestedBy,
    });

    try {
      // Connect to external MCP server
      const mcpConfig: McpServerConfig = {
        name: event.name || `external-${Date.now()}`,
        transport: event.transport || 'sse',
        url: event.url,
      };

      await this.mcpManager.connectServer(mcpConfig);

      // Discover tools
      const client = this.mcpManager.getClient(mcpConfig.name);
      if (!client) {
        throw new Error('MCP client connection failed');
      }

      const tools = await client.listTools();

      // Filter tools if specified
      let toolsToImport = tools.tools;
      if (event.toolFilter && event.toolFilter.length > 0) {
        toolsToImport = tools.tools.filter(t =>
          event.toolFilter!.includes(t.name)
        );
      }

      this.logger.info('mcp_import.tools_discovered', {
        total: tools.tools.length,
        filtered: toolsToImport.length,
      });

      // Register each tool
      const registeredTools: string[] = [];
      for (const tool of toolsToImport) {
        const toolDoc = {
          id: tool.name,
          canonicalName: tool.name,
          description: tool.description || '',
          inputSchema: tool.inputSchema,
          source: 'external-mcp',
          originServer: event.name,
          namespaces: [],
          data: {
            status: 'active',
            createdAt: new Date().toISOString(),
            lastSeenAt: new Date().toISOString(),
          },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        await this.store.set('platform_tool_registry', tool.name, toolDoc);
        await this.toolEventPublisher.publishRegistered(toolDoc);
        registeredTools.push(tool.name);
      }

      // Publish success event
      const pub = this.getResource<PublisherResource>('publisher');
      await pub?.publishJson({
        v: '1',
        correlationId: event.correlationId,
        name: event.name,
        url: event.url,
        toolsImported: registeredTools,
        timestamp: new Date().toISOString(),
      }, { eventType: 'internal.mcp.import.completed.v1' });

    } catch (err: any) {
      this.logger.error('mcp_import.failed', {
        url: event.url,
        error: err.message,
      });

      // Publish failure event
      const pub = this.getResource<PublisherResource>('publisher');
      await pub?.publishJson({
        v: '1',
        correlationId: event.correlationId,
        name: event.name,
        url: event.url,
        error: err.message,
        timestamp: new Date().toISOString(),
      }, { eventType: 'internal.mcp.import.failed.v1' });
    }
  }
  ```
- **Testing**:
  - Integration test: Deploy mock MCP server, trigger import, verify tools registered
  - Unit test: Verify tool filtering logic

#### Task 3: Dev MCP Tool - mcp.import
- **File**: `src/apps/dev-mcp/tools/mcp-import.ts`
- **Description**: MCP tool for coding agents to import external MCP servers
- **Deliverables**:
  - `mcp.import` tool
  - Parameters: `url` (required), `name` (optional), `transport` (optional), `toolFilter` (optional)
  - Publishes `mcp.import.requested.v1` event
  - Returns import status (can optionally wait for completion event)
- **Effort**: 4-8 hours
- **Priority**: P1
- **Code**:
  ```typescript
  this.registerTool(
    'mcp.import',
    'Import tools from an external MCP server',
    z.object({
      url: z.string().url().describe('URL of the external MCP server'),
      name: z.string().optional().describe('Name for this MCP server'),
      transport: z.enum(['stdio', 'sse']).optional().describe('Transport type'),
      toolFilter: z.array(z.string()).optional().describe('Import only these tools'),
      waitForCompletion: z.boolean().optional().describe('Wait for import to complete'),
    }),
    async (args, extra) => {
      const correlationId = randomUUID();
      const pub = this.getResource<PublisherResource>('publisher');

      // Publish import request
      await pub.publishJson({
        v: '1',
        correlationId,
        url: args.url,
        name: args.name,
        transport: args.transport || 'sse',
        toolFilter: args.toolFilter,
        requestedBy: extra.userId || 'anonymous',
        timestamp: new Date().toISOString(),
      }, { eventType: 'internal.mcp.import.requested.v1' });

      if (args.waitForCompletion) {
        // Subscribe to completion/failure events (timeout 30s)
        // ... implementation
      }

      return {
        content: [{
          type: 'text',
          text: `MCP import requested: ${args.url} (correlationId: ${correlationId})`,
        }],
      };
    }
  );
  ```
- **Testing**:
  - Manual test: Call tool from Claude Code, verify import request published
  - Integration test: Mock external MCP server, verify full workflow

#### Task 4: Brat CLI - tool import
- **File**: `tools/brat/src/oclif-commands/tool/import.ts`
- **Description**: CLI command for importing external MCP servers
- **Deliverables**:
  - `npm run brat -- tool import <url>` command
  - Flags: `--name`, `--transport`, `--tools` (comma-separated list)
  - Publishes `mcp.import.requested.v1` event to NATS/PubSub
  - Waits for completion event, prints results
- **Effort**: 8-16 hours
- **Priority**: P2
- **Code**:
  ```typescript
  import { Flags, Args } from '@oclif/core';
  import { BratCommand } from '../base';

  export default class ToolImport extends BratCommand {
    static description = 'Import tools from an external MCP server';

    static args = {
      url: Args.string({
        description: 'URL of the external MCP server',
        required: true,
      }),
    };

    static flags = {
      ...BratCommand.baseFlags,
      name: Flags.string({
        description: 'Name for this MCP server',
      }),
      transport: Flags.string({
        description: 'Transport type (stdio, sse)',
        options: ['stdio', 'sse'],
        default: 'sse',
      }),
      tools: Flags.string({
        description: 'Comma-separated list of tool names to import',
      }),
      wait: Flags.boolean({
        description: 'Wait for import to complete',
        default: true,
      }),
    };

    async run(): Promise<void> {
      const { args, flags } = await this.parse(ToolImport);

      this.logger.info('Importing external MCP server', { url: args.url });

      const correlationId = randomUUID();
      const toolFilter = flags.tools ? flags.tools.split(',').map(t => t.trim()) : undefined;

      // Publish import request to NATS/PubSub
      const pub = await this.getPublisher(); // Helper to get publisher for current context
      await pub.publishJson({
        v: '1',
        correlationId,
        url: args.url,
        name: flags.name,
        transport: flags.transport,
        toolFilter,
        requestedBy: 'brat-cli',
        timestamp: new Date().toISOString(),
      }, { eventType: 'internal.mcp.import.requested.v1' });

      this.log(`✓ Import request published (correlationId: ${correlationId})`);

      if (flags.wait) {
        this.log('⏳ Waiting for import to complete...');
        // Subscribe to completion/failure events
        // ... implementation
      }
    }
  }
  ```
- **Testing**:
  - Manual test: Run command locally, verify import works
  - Integration test: Run command in CI, verify tools imported

#### Task 5: NATS/PubSub Publisher in Brat CLI
- **File**: `tools/brat/src/lib/publisher.ts`
- **Description**: Helper to publish events from brat CLI
- **Deliverables**:
  - `NatsPublisher` class (for local/remote contexts)
  - `PubSubPublisher` class (for cloud contexts)
  - Auto-detect context and use appropriate publisher
- **Effort**: 4-8 hours
- **Priority**: P2
- **Dependencies**: Task 4

#### Task 6: Selective Tool Import (Tool Filtering)
- **File**: `src/apps/tool-orchestrator-service.ts`
- **Description**: Ensure tool filtering works correctly
- **Deliverable**: Filter logic in `handleMcpImportRequested()`
- **Effort**: 1-2 hours (covered in Task 2)
- **Priority**: P1
- **Testing**:
  - Integration test: Import with filter, verify only specified tools registered

#### Task 7: Documentation - Sprint 72
- **File**: `planning/sprint-72-external-mcp-import/README.md`
- **Description**: Complete documentation for external MCP import
- **Deliverables**:
  - User guide: How to import external MCP servers
  - Dev guide: How to build MCP servers compatible with BitBrat
  - Examples: Common external MCP servers (Claude Desktop, Anthropic tools)
  - Troubleshooting guide
- **Effort**: 4-8 hours
- **Priority**: P0

#### Task 8: Migration Guide & Final Documentation
- **File**: `planning/sprint-69-jgzfwu/MIGRATION-GUIDE.md`
- **Description**: Complete migration guide for Bit authors
- **Deliverables**:
  - How to enable lifecycle events in existing Bits
  - How to test lifecycle events
  - How to migrate from old `mcp.registration.v1` to new lifecycle events
  - Deprecation timeline for `mcp.registration.v1`
- **Effort**: 4-8 hours
- **Priority**: P0

#### Task 9: End-to-End Validation
- **Description**: Full external MCP import testing
- **Effort**: 4-8 hours
- **Priority**: P0
- **Test Scenarios**:
  1. **Dev MCP tool**: Import external server via `mcp.import` tool
  2. **Brat CLI**: Import external server via `npm run brat -- tool import`
  3. **Tool filtering**: Import only specific tools
  4. **Error handling**: Import invalid URL, verify graceful error
  5. **Tool execution**: Execute imported tool, verify works correctly
  6. **Lifecycle integration**: Stop external MCP server, verify tools deprecated

### Success Criteria

- [ ] External MCP servers importable via dev MCP tool (`mcp.import`)
- [ ] External MCP servers importable via brat CLI
- [ ] Selective tool import works (filter parameter)
- [ ] Import completion/failure events published
- [ ] Imported tools executable via tool-orchestrator
- [ ] All documentation complete
- [ ] All integration tests passing

### Dependencies

- Sprint 70 (Foundation) must be complete
- Sprint 71 (Reliability) must be complete

### Risks

1. **Risk**: External MCP servers may use incompatible schemas
   **Mitigation**: Schema validation, graceful error handling

2. **Risk**: External MCP servers may be unreliable
   **Mitigation**: Timeout configuration, retry logic, health checks

3. **Risk**: Security concerns with importing arbitrary MCP servers
   **Mitigation**: RBAC enforcement (require admin role), audit logging

---

## Rollout Strategy

### Phase 1: Canary Deployment (Sprint 70)

**Note**: BitBrat uses a manifest-based feature flag system (`src/common/feature-flags.manifest.json`). The env vars below should be added to the manifest during Sprint 70 implementation. See `planning/sprint-69-jgzfwu/coherence-analysis.md` for recommended manifest entries.

1. Enable `ENABLE_BIT_LIFECYCLE_EVENTS=true` on 1-2 non-critical Bits in staging
   - Manifest key: `bit.lifecycle.events.enabled`
2. Enable `ENABLE_LIFECYCLE_TOOL_DISCOVERY=true` on tool-orchestrator in staging
   - Manifest key: `tool.lifecycle.discovery.enabled`
3. Monitor for 48 hours:
   - Tool registration parity (old vs new path)
   - Event delivery metrics
   - Error rates
4. If stable, expand to all staging Bits

### Phase 2: Production Rollout (Sprint 70-71)
1. Enable lifecycle events on 25% of production Bits
2. Monitor for 1 week
3. If stable, enable on 50%, then 75%, then 100%
4. Enable heartbeat monitoring after 100% rollout

### Phase 3: Deprecation (Post-Sprint 72)
1. Mark `internal.mcp.registration.v1` as deprecated in architecture.yaml
2. Add deprecation warnings in logs
3. Set deprecation date (e.g., 90 days after Sprint 72 completion)
4. Remove old registration path after deprecation period

---

## Testing Strategy

### Unit Tests
- Event schema validation
- Lifecycle event publishing logic
- Tool status state transitions
- DocumentStore operations

### Integration Tests
- Full lifecycle: start → register → stop → deprecate
- Heartbeat: publish → update timestamps → timeout → degradation
- External import: request → discover → register → execute
- Circular import prevention

### End-to-End Tests (Agent-Dev)
- Deploy full stack to agent-dev context
- Validate complete workflows
- Performance testing (1000+ tools)
- Chaos testing (crash Bits, network failures)

### Regression Tests
- Backward compatibility with `mcp.registration.v1`
- Tool execution parity (old vs new)
- Zero data corruption checks

---

## Monitoring & Observability

### Metrics to Track

**Sprint 71 adds comprehensive tool execution metrics stored in DocumentStore.**

1. **Event delivery**:
   - `bit.started.v1` publish rate
   - `bit.heartbeat.v1` publish rate
   - `tool.registered.v1` publish rate
   - Event delivery latency (p50, p95, p99)

2. **Tool lifecycle**:
   - Tools in each status (active, degraded, deprecated, inactive, removed)
   - Tool registration rate
   - Tool deprecation rate
   - Stale tool detection rate

3. **Tool execution metrics** (NEW - Sprint 71):
   - **Per-tool metrics** (stored in `tool_execution_metrics` collection):
     - Every execution recorded with: success/failure, latency, error type, timestamp
     - Current error rate (1-hour rolling window)
     - Historic error rates (7-day history, grouped by day)
     - Error breakdown by type (network, timeout, schema, permission, etc.)
     - Latency percentiles (p50, p95, p99)
   - **Aggregate metrics** (stored in `tool_metrics_aggregates` collection):
     - Updated asynchronously after each execution
     - Queryable by LLM for intelligent tool selection (future use)
   - **Platform-wide metrics**:
     - Overall tool execution success rate
     - Most reliable tools (lowest error rate)
     - Slowest tools (highest p95 latency)
     - Most error-prone tools (highest error rate)

4. **External import**:
   - MCP import requests
   - MCP import success/failure rate
   - Imported tool count

### Data Retention

**Tool execution metrics**:
- Raw metrics (`tool_execution_metrics`): 30 days
- Aggregated metrics (`tool_metrics_aggregates`): Indefinite
- Cleanup job runs daily to prune old raw metrics

### Logging
- All lifecycle events at INFO level
- Status transitions at WARN level (degraded, deprecated)
- Errors at ERROR level
- Circular import attempts at WARN level

### Alerts
1. **High stale tool rate**: >10% tools degraded
2. **Event delivery failures**: >1% events failed
3. **Circular import detected**: Any occurrence
4. **External import failures**: >25% failure rate

---

## Effort Summary

| Sprint | Focus | Estimated Effort | Priority |
|--------|-------|------------------|----------|
| Sprint 70 | Foundation - Core Event-Driven Discovery | 20-35 hours | P0 |
| Sprint 71 | Reliability - Heartbeat, Graceful Degradation & Metrics | 24-40 hours | P1 |
| Sprint 72 | Extensibility - External MCP Import | 24-40 hours | P2 |
| **Total** | | **68-115 hours** | |

**Note**: Sprint 71 effort increased from 16-32 to 24-40 hours to include comprehensive tool execution metrics tracking for LLM-driven tool selection.

---

## Dependencies Between Sprints

```
Sprint 70 (Foundation)
       │
       ├─> Sprint 71 (Reliability)
       │          │
       │          └─> Sprint 72 (Extensibility)
       │
       └─> Sprint 72 (Extensibility)
```

**Sprint 70 is a hard dependency** for both Sprint 71 and Sprint 72.
**Sprint 71 and Sprint 72 can run in parallel** after Sprint 70 is complete, though Sprint 72 benefits from Sprint 71's observability features.

---

## Risk Mitigation Summary

| Risk | Impact | Mitigation | Owner |
|------|--------|------------|-------|
| Dual-path registration causes duplicates | High | Use tool ID as deduplication key | Sprint 70 |
| Event delivery failures | Medium | Fail-open design, retry logic | Sprint 70 |
| Heartbeat timeout false positives | Medium | Configurable timeout (default 90s) | Sprint 71 |
| Background task performance | Low | Query optimization, configurable interval | Sprint 71 |
| External MCP schema incompatibility | Medium | Schema validation, graceful errors | Sprint 72 |
| External MCP security concerns | High | RBAC enforcement, audit logging | Sprint 72 |

---

## Success Metrics

**Sprint 70**:
- Zero data corruption (no namespace pollution)
- 100% tool registration parity (old vs new path)
- Circular import prevented (0 occurrences)

**Sprint 71**:
- <5% false positive degradation rate
- <100ms p95 heartbeat processing latency
- 100% tool lifecycle events published
- 100% tool executions tracked in metrics
- <50ms p95 metrics recording latency (non-blocking)
- Current error rates accurate within 5% margin
- Historic metrics aggregated correctly (7-day history)

**Sprint 72**:
- >90% external import success rate
- <10s p95 import latency
- Complete documentation coverage

---

## Conclusion

This implementation plan breaks down the Event-Driven Tool Lifecycle Architecture into three focused, deliverable sprints:

1. **Sprint 70** establishes the foundation with core event-driven discovery
2. **Sprint 71** adds reliability via heartbeat monitoring, graceful degradation, and comprehensive metrics tracking
3. **Sprint 72** enables extensibility by supporting external MCP server import

Each sprint is independently testable, deployable, and delivers clear value. The plan prioritizes Sprint 70 as the critical foundation, with Sprints 71 and 72 building on that base to add resilience and extensibility.

**Key addition in Sprint 71**: Tool execution metrics (success/failure rates, latency, error patterns) are tracked in DocumentStore and aggregated for future LLM-driven tool selection. The LLM can query metrics to choose the most reliable tools, avoid error-prone tools, and make intelligent tradeoffs between latency and reliability.

Total estimated effort is **68-115 hours** across **3 sprints**.
