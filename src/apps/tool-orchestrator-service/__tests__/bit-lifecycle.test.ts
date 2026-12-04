/**
 * Sprint 70: tool-orchestrator Bit lifecycle handling.
 *
 * BL-004: circular-import guard on every discovery path (mcp.registration.v1, RegistryWatcher).
 */

import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { features, FF_TOOL_LIFECYCLE_DISCOVERY } from '../../../common/feature-flags';
import { INTERNAL_MCP_REGISTRATION_V1 } from '../../../types/events';

const SELF = 'tool-orchestrator';

describe('tool-orchestrator Bit lifecycle (Sprint 70)', () => {
  const savedServiceName = process.env.SERVICE_NAME;
  let server: ToolOrchestratorServer;
  let s: any; // private-member access for handler-level tests
  let warn: jest.SpyInstance;

  beforeEach(() => {
    process.env.SERVICE_NAME = SELF;
    features.reset();
    server = new ToolOrchestratorServer();
    s = server as any;
    s.mcpServerStore = { upsert: jest.fn().mockResolvedValue(undefined) };
    s.mcpClientManager = {
      connectServer: jest.fn().mockResolvedValue(undefined),
      disconnectServer: jest.fn().mockResolvedValue(undefined),
    };
    s.loadToolsFromRegistry = jest.fn().mockResolvedValue(undefined);
    warn = jest.spyOn(s.getLogger(), 'warn');
  });

  afterEach(async () => {
    await server.close('test');
    features.reset();
    if (savedServiceName === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = savedServiceName;
  });

  const registration = (name: string) => ({
    v: '2',
    correlationId: `reg-${name}-1`,
    type: INTERNAL_MCP_REGISTRATION_V1,
    payload: { name, transport: 'sse', url: `http://${name}.bitbrat.local:3000/mcp`, status: 'active' },
  });

  describe('BL-004 circular-import guard', () => {
    it('runs with lifecycle discovery flag OFF (guard is unconditional)', () => {
      expect(features.enabled(FF_TOOL_LIFECYCLE_DISCOVERY)).toBe(false);
      expect(s.serviceName).toBe(SELF);
    });

    it('ignores its own internal.mcp.registration.v1 (no service_registry write)', async () => {
      await s.handleMcpRegistration(registration(SELF));
      expect(s.mcpServerStore.upsert).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'bit_lifecycle.skipping_self',
        expect.objectContaining({ path: INTERNAL_MCP_REGISTRATION_V1, name: SELF })
      );
    });

    it('still stores registrations from other Bits', async () => {
      await s.handleMcpRegistration(registration('utility'));
      expect(s.mcpServerStore.upsert).toHaveBeenCalledWith(
        'utility',
        expect.objectContaining({ name: 'utility', url: 'http://utility.bitbrat.local:3000/mcp' })
      );
      expect(warn).not.toHaveBeenCalledWith('bit_lifecycle.skipping_self', expect.anything());
    });

    it('RegistryWatcher: does not connect to a persisted self record', async () => {
      await s.handleRegistryServerActive({ name: SELF, url: 'http://tool-orchestrator.bitbrat.local:3000/mcp' });
      expect(s.mcpClientManager.connectServer).not.toHaveBeenCalled();
      expect(s.loadToolsFromRegistry).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'bit_lifecycle.skipping_self',
        expect.objectContaining({ path: 'registry-watcher', name: SELF })
      );
    });

    it('RegistryWatcher: connects to other servers and refreshes the tool cache', async () => {
      const cfg = { name: 'reflex', url: 'http://reflex.bitbrat.local:3000/mcp', transport: 'sse' };
      await s.handleRegistryServerActive(cfg);
      expect(s.mcpClientManager.connectServer).toHaveBeenCalledWith(cfg);
      expect(s.loadToolsFromRegistry).toHaveBeenCalled();
    });

    it('lifecycle coordinator is wired with the same self guard', async () => {
      const { BitLifecycleCoordinator } = require('../modules/lifecycle/bit-lifecycle-coordinator');
      const store = { get: jest.fn(), set: jest.fn() };
      const coord = new BitLifecycleCoordinator({
        store, mcpServerStore: s.mcpServerStore, logger: s.getLogger(),
        isSelf: (n: string, p: string, c: any) => s.isSelfImport(n, p, c), reloadTools: jest.fn(),
      });
      const self = {
        v: '1', eventType: 'started', correlationId: 'c', instanceId: 'i', bitName: SELF, bitCategory: 'platform',
        bitProfile: 'core', mcpExposure: 'platform-only', host: 'h', port: 3000, healthEndpoint: 'x',
        timestamp: '2026-11-30T00:00:00Z', mcpEndpoint: 'http://tool-orchestrator.bitbrat.local:3000/mcp',
      };
      expect(await coord.handleStarted(self)).toBe('self');
      expect(store.get).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('bit_lifecycle.skipping_self', expect.objectContaining({ path: 'internal.bit.started.v1' }));
    });

    it('isSelfImport is false for empty/other names', () => {
      expect(s.isSelfImport(undefined, 'x')).toBe(false);
      expect(s.isSelfImport('', 'x')).toBe(false);
      expect(s.isSelfImport('tool-orchestrator-2', 'x')).toBe(false);
      expect(s.isSelfImport(SELF, 'x')).toBe(true);
    });
  });
});

describe('tool-orchestrator lifecycle subscriptions (BL-005/BL-006 wiring)', () => {
  const { INTERNAL_BIT_STARTED_V1, INTERNAL_BIT_STOPPED_V1, INTERNAL_BIT_HEARTBEAT_V1 } = require('../../../types/events');
  const savedServiceName = process.env.SERVICE_NAME;
  let server: ToolOrchestratorServer;
  let s: any;
  let handlers: Map<string, (event: unknown, attrs: any, ctx: any) => Promise<void>>;

  beforeEach(() => {
    process.env.SERVICE_NAME = SELF;
    features.reset();
    server = new ToolOrchestratorServer();
    s = server as any;
    handlers = new Map();
    s.onMessage = jest.fn(async (cfg: any, handler: any) => { handlers.set(cfg.destination, handler); });
    s.bitLifecycle = {
      handleStarted: jest.fn().mockResolvedValue('registered'),
      handleStopped: jest.fn().mockResolvedValue('stopped'),
      handleHeartbeat: jest.fn().mockResolvedValue('recorded'),
    };
  });

  afterEach(async () => {
    await server.close('test');
    features.reset();
    if (savedServiceName === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = savedServiceName;
  });

  it('does not subscribe when tool.lifecycle.discovery.enabled is off (default)', async () => {
    expect(await s.subscribeBitLifecycle()).toBe(false);
    expect(s.onMessage).not.toHaveBeenCalled();
  });

  it('subscribes to internal.bit.started.v1 on the tool-orchestrator queue when enabled', async () => {
    features.setOverride(FF_TOOL_LIFECYCLE_DISCOVERY, 'true');
    expect(await s.subscribeBitLifecycle()).toBe(true);
    expect(s.onMessage).toHaveBeenCalledWith(
      { destination: INTERNAL_BIT_STARTED_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      expect.any(Function)
    );
  });

  it('delegates to the coordinator and acks', async () => {
    features.setOverride(FF_TOOL_LIFECYCLE_DISCOVERY, 'true');
    await s.subscribeBitLifecycle();
    const ctx = { ack: jest.fn().mockResolvedValue(undefined), nack: jest.fn() };
    const event = { bitName: 'utility' };
    await handlers.get(INTERNAL_BIT_STARTED_V1)!(event, {}, ctx);
    expect(s.bitLifecycle.handleStarted).toHaveBeenCalledWith(event);
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect(ctx.nack).not.toHaveBeenCalled();
  });

  it('fail-open: logs handler errors and still acks', async () => {
    features.setOverride(FF_TOOL_LIFECYCLE_DISCOVERY, 'true');
    await s.subscribeBitLifecycle();
    s.bitLifecycle.handleStarted.mockRejectedValue(new Error('db down'));
    const error = jest.spyOn(s.getLogger(), 'error');
    const ctx = { ack: jest.fn().mockResolvedValue(undefined), nack: jest.fn() };
    await expect(handlers.get(INTERNAL_BIT_STARTED_V1)!({ bitName: 'utility', instanceId: 'i1' }, {}, ctx)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('bit_lifecycle.started_handler_failed', expect.objectContaining({ bitName: 'utility', error: 'db down' }));
    expect(ctx.ack).toHaveBeenCalledTimes(1);
  });

  it('also subscribes to internal.bit.stopped.v1 on the tool-orchestrator queue when enabled', async () => {
    features.setOverride(FF_TOOL_LIFECYCLE_DISCOVERY, 'true');
    await s.subscribeBitLifecycle();
    expect(s.onMessage).toHaveBeenCalledWith(
      { destination: INTERNAL_BIT_STOPPED_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      expect.any(Function)
    );
    expect([...handlers.keys()].sort()).toEqual([INTERNAL_BIT_STARTED_V1, INTERNAL_BIT_STOPPED_V1, INTERNAL_BIT_HEARTBEAT_V1].sort());
  });

  it('Sprint 71: subscribes to internal.bit.heartbeat.v1 under the discovery flag (not the monitor flag)', async () => {
    features.setOverride(FF_TOOL_LIFECYCLE_DISCOVERY, 'true');
    await s.subscribeBitLifecycle();
    expect(s.onMessage).toHaveBeenCalledWith(
      { destination: INTERNAL_BIT_HEARTBEAT_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      expect.any(Function)
    );
  });

  it('Sprint 71: heartbeat delegates to the coordinator and acks; fail-open on error', async () => {
    features.setOverride(FF_TOOL_LIFECYCLE_DISCOVERY, 'true');
    await s.subscribeBitLifecycle();
    const ctx = { ack: jest.fn().mockResolvedValue(undefined), nack: jest.fn() };
    await handlers.get(INTERNAL_BIT_HEARTBEAT_V1)!({ bitName: 'utility' }, {}, ctx);
    expect(s.bitLifecycle.handleHeartbeat).toHaveBeenCalledWith({ bitName: 'utility' });

    s.bitLifecycle.handleHeartbeat.mockRejectedValue(new Error('db down'));
    const error = jest.spyOn(s.getLogger(), 'error');
    await handlers.get(INTERNAL_BIT_HEARTBEAT_V1)!({ bitName: 'utility', instanceId: 'i1' }, {}, ctx);
    expect(error).toHaveBeenCalledWith('bit_lifecycle.heartbeat_handler_failed', expect.objectContaining({ error: 'db down' }));
    expect(ctx.ack).toHaveBeenCalledTimes(2);
    expect(ctx.nack).not.toHaveBeenCalled();
  });

  it('stopped: delegates to the coordinator and acks; fail-open on error', async () => {
    features.setOverride(FF_TOOL_LIFECYCLE_DISCOVERY, 'true');
    await s.subscribeBitLifecycle();
    const ctx = { ack: jest.fn().mockResolvedValue(undefined), nack: jest.fn() };
    await handlers.get(INTERNAL_BIT_STOPPED_V1)!({ bitName: 'utility' }, {}, ctx);
    expect(s.bitLifecycle.handleStopped).toHaveBeenCalledWith({ bitName: 'utility' });

    s.bitLifecycle.handleStopped.mockRejectedValue(new Error('db down'));
    const error = jest.spyOn(s.getLogger(), 'error');
    await handlers.get(INTERNAL_BIT_STOPPED_V1)!({ bitName: 'utility', instanceId: 'i1' }, {}, ctx);
    expect(error).toHaveBeenCalledWith('bit_lifecycle.stopped_handler_failed', expect.objectContaining({ error: 'db down' }));
    expect(ctx.ack).toHaveBeenCalledTimes(2);
    expect(ctx.nack).not.toHaveBeenCalled();
  });
});

describe('tool-orchestrator heartbeat monitor wiring (Sprint 71, BL-007)', () => {
  const { FF_TOOL_HEARTBEAT_MONITOR } = require('../../../common/feature-flags');
  let server: ToolOrchestratorServer;
  let s: any;
  const store = { query: jest.fn().mockResolvedValue([]) };

  beforeEach(() => {
    features.reset();
    server = new ToolOrchestratorServer();
    s = server as any;
    s.bitLifecycle = { degradeIfSilent: jest.fn() };
  });

  afterEach(async () => {
    await server.close('test');
    features.reset();
  });

  it('does not start when tool.heartbeat.monitor.enabled is off (default)', () => {
    expect(s.startHeartbeatMonitor(store)).toBe(false);
    expect(s.heartbeatMonitor).toBeUndefined();
  });

  it('starts when the flag is on, and close() stops it', async () => {
    features.setOverride(FF_TOOL_HEARTBEAT_MONITOR, 'true');
    expect(s.startHeartbeatMonitor(store)).toBe(true);
    expect(s.heartbeatMonitor.isRunning()).toBe(true);
    await server.close('test');
    expect(s.heartbeatMonitor.isRunning()).toBe(false);
  });

  it('close() clears the 60 s registry cache refresh interval', async () => {
    const timer = setInterval(() => undefined, 60_000);
    s.cacheRefreshInterval = timer;
    const clear = jest.spyOn(global, 'clearInterval');
    await server.close('test');
    expect(clear).toHaveBeenCalledWith(timer);
    expect(s.cacheRefreshInterval).toBeUndefined();
    clear.mockRestore();
  });
});

describe('tool-orchestrator registry adapter (BL-006, D5)', () => {
  const { McpClientManager } = require('../../../common/mcp/client-manager');
  let server: ToolOrchestratorServer;
  let s: any;

  beforeEach(() => {
    server = new ToolOrchestratorServer();
    s = server as any;
  });
  afterEach(async () => { await server.close('test'); });

  const disconnectWith = async (adapter: any) => {
    const manager = new McpClientManager(server as any, adapter);
    (manager as any).serverTools.set('utility', ['mcp:utility/bit.health', 'mcp:counter.get']);
    (manager as any).serverResources?.set?.('utility', ['res://x']);
    (manager as any).serverPrompts?.set?.('utility', ['p1']);
    await manager.disconnectServer('utility');
  };

  it('baseline: an adapter without unregister methods makes disconnectServer throw (pre-Sprint-70 behavior)', async () => {
    const { unregisterTool, unregisterResource, unregisterPrompt, ...legacy } = s.createToolRegistryAdapter();
    void unregisterTool; void unregisterResource; void unregisterPrompt;
    await expect(disconnectWith(legacy)).rejects.toThrow(TypeError);
  });

  it('disconnectServer succeeds and keeps persisted tools (no-op unregister)', async () => {
    s.toolRegistry = { deleteTool: jest.fn(), updateTool: jest.fn(), getTool: jest.fn(), queryTools: jest.fn() };
    await expect(disconnectWith(s.createToolRegistryAdapter())).resolves.toBeUndefined();
    expect(s.toolRegistry.deleteTool).not.toHaveBeenCalled();
    expect(s.toolRegistry.updateTool).not.toHaveBeenCalled();
  });

  describe('Sprint 71 (BL-009): tool registered event (v2 since Sprint 72) only for new rows', () => {
    const bitTool = { id: 'mcp:get_current_time', displayName: 'get_current_time', description: 'd', originServer: 'utility', inputSchema: { type: 'object' } };

    beforeEach(() => {
      s.toolEvents = { publishRegistered: jest.fn().mockResolvedValue(true) };
      s.toolRegistry = { getTool: jest.fn(), registerTool: jest.fn().mockResolvedValue(undefined), updateTool: jest.fn().mockResolvedValue(undefined) };
    });

    it('publishes registered after a new row is written', async () => {
      s.toolRegistry.getTool.mockResolvedValue(null);
      await s.createToolRegistryAdapter().registerTool(bitTool);
      expect(s.toolRegistry.registerTool).toHaveBeenCalledTimes(1);
      expect(s.toolEvents.publishRegistered).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'mcp:get_current_time', sourceMetadata: { mcpServer: { name: 'utility', version: undefined } } }),
        { trigger: 'discovery' },
      );
    });

    it('does not publish on re-discovery of an existing tool', async () => {
      s.toolRegistry.getTool.mockResolvedValue({ id: 'mcp:get_current_time' });
      await s.createToolRegistryAdapter().registerTool(bitTool);
      expect(s.toolRegistry.updateTool).toHaveBeenCalled();
      expect(s.toolEvents.publishRegistered).not.toHaveBeenCalled();
    });

    it('does not publish when the write fails', async () => {
      s.toolRegistry.getTool.mockResolvedValue(null);
      s.toolRegistry.registerTool.mockRejectedValue(new Error('db down'));
      await expect(s.createToolRegistryAdapter().registerTool(bitTool)).rejects.toThrow('db down');
      expect(s.toolEvents.publishRegistered).not.toHaveBeenCalled();
    });
  });
});

describe('tool-orchestrator tool event wiring (Sprint 71, BL-009)', () => {
  let server: ToolOrchestratorServer;
  let s: any;

  beforeEach(() => {
    server = new ToolOrchestratorServer();
    s = server as any;
    s.toolGateway = { invalidateTools: jest.fn() };
    s.toolEvents = { publishTransitionBatch: jest.fn().mockResolvedValue(2), publishRemoved: jest.fn().mockResolvedValue(true) };
  });
  afterEach(async () => { await server.close('test'); });

  it('transitions invalidate the cache and publish the batch', async () => {
    const batch = { bitName: 'utility', instanceId: 'i1', trigger: 'bit.stopped', correlationId: 'c', to: 'deprecated', at: 't', tools: [{ id: 'mcp:a', from: 'active' }] };
    await s.handleToolTransitions(batch);
    expect(s.toolGateway.invalidateTools).toHaveBeenCalledWith(['mcp:a']);
    expect(s.toolEvents.publishTransitionBatch).toHaveBeenCalledWith(batch);
  });

  it('removals invalidate the cache and publish removed', async () => {
    const ctx = { reason: 'r', removedBy: 'admin', trigger: 'admin' };
    await s.handleToolRemoved({ id: 'grockle' }, ctx);
    expect(s.toolGateway.invalidateTools).toHaveBeenCalledWith(['grockle']);
    expect(s.toolEvents.publishRemoved).toHaveBeenCalledWith({ id: 'grockle' }, ctx);
  });

  it('the real publisher sends an InternalEventV2 on the bus prefix + v2 topic with service-event attributes (Sprint 72, BL-021)', async () => {
    const messageBus = require('../../../services/message-bus');
    const original = messageBus.createMessagePublisher;
    const publishJson = jest.fn().mockResolvedValue('id');
    messageBus.createMessagePublisher = jest.fn(() => ({ publishJson }));
    const { FF_TOOL_LIFECYCLE_EVENTS } = require('../../../common/feature-flags');
    features.setOverride(FF_TOOL_LIFECYCLE_EVENTS, 'true');
    try {
      const publisher = s.createToolEventPublisher();
      await publisher.publishRemoved({ id: 'grockle' }, { reason: 'r', removedBy: 'admin', trigger: 'admin' });
      const prefix = s.getConfig().busPrefix || '';
      expect(messageBus.createMessagePublisher).toHaveBeenCalledWith(`${prefix}internal.tool.removed.v2`);
      expect(messageBus.createMessagePublisher).not.toHaveBeenCalledWith(`${prefix}internal.tool.removed.v1`);
      const [event, attrs] = publishJson.mock.calls[0];
      expect(event).toMatchObject({
        v: '2',
        type: 'tool.removed.v2',
        ingress: { source: s.serviceName, connector: 'system' },
        payload: expect.objectContaining({ eventType: 'removed', toolId: 'grockle', removedBy: 'admin' }),
      });
      expect(attrs).toMatchObject({ type: 'tool.removed.v2', source: s.serviceName, correlationId: event.correlationId, idempotencyKey: event.payload.eventId });
    } finally {
      messageBus.createMessagePublisher = original;
      features.reset();
    }
  });
});

describe('tool-orchestrator internal.mcp.registration.v1 subscription acks (BL-013)', () => {
  const savedServiceName = process.env.SERVICE_NAME;
  let server: ToolOrchestratorServer;
  let s: any;
  let handler: (event: unknown, attrs: any, ctx: any) => Promise<void>;
  let ctx: { ack: jest.Mock; nack: jest.Mock };

  const reg = (name: string, extra: Record<string, unknown> = {}) => ({
    v: '2',
    correlationId: `reg-${name}-1`,
    type: INTERNAL_MCP_REGISTRATION_V1,
    payload: { name, transport: 'sse', url: `http://${name}.bitbrat.local:3000/mcp`, status: 'active', ...extra },
  });

  beforeEach(async () => {
    process.env.SERVICE_NAME = SELF;
    features.reset();
    server = new ToolOrchestratorServer();
    s = server as any;
    s.mcpServerStore = { upsert: jest.fn().mockResolvedValue(undefined) };
    s.onMessage = jest.fn(async (_cfg: any, h: any) => { handler = h; });
    ctx = { ack: jest.fn().mockResolvedValue(undefined), nack: jest.fn() };
    await s.subscribeMcpRegistration();
  });

  afterEach(async () => {
    await server.close('test');
    features.reset();
    if (savedServiceName === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = savedServiceName;
  });

  it('subscribes with explicit ack on the dedicated tool-orchestrator queue', () => {
    expect(s.onMessage).toHaveBeenCalledWith(
      { destination: INTERNAL_MCP_REGISTRATION_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      expect.any(Function)
    );
  });

  it('acks a stored registration exactly once', async () => {
    await handler(reg('utility'), {}, ctx);
    expect(s.mcpServerStore.upsert).toHaveBeenCalledTimes(1);
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect(ctx.nack).not.toHaveBeenCalled();
  });

  it('acks an unchanged re-registration (no write)', async () => {
    await handler(reg('utility'), {}, ctx);
    await handler(reg('utility'), {}, ctx);
    expect(s.mcpServerStore.upsert).toHaveBeenCalledTimes(1);
    expect(ctx.ack).toHaveBeenCalledTimes(2);
  });

  it('acks its own registration (self-import skipped) and invalid payloads', async () => {
    await handler(reg(SELF), {}, ctx);
    await handler({ correlationId: 'bad', payload: { name: 'x' } }, {}, ctx);
    expect(s.mcpServerStore.upsert).not.toHaveBeenCalled();
    expect(ctx.ack).toHaveBeenCalledTimes(2);
  });

  it('acks when the store write fails (fail-open; logged by handleMcpRegistration)', async () => {
    s.mcpServerStore.upsert.mockRejectedValueOnce(new Error('db down'));
    const error = jest.spyOn(s.getLogger(), 'error');
    await handler(reg('utility'), {}, ctx);
    expect(error).toHaveBeenCalledWith('tool_orchestrator.registration.store_failed', expect.objectContaining({ name: 'utility' }));
    expect(ctx.ack).toHaveBeenCalledTimes(1);
  });

  it('acks and logs when the handler throws unexpectedly', async () => {
    s.handleMcpRegistration = jest.fn().mockRejectedValue(new Error('boom'));
    const error = jest.spyOn(s.getLogger(), 'error');
    await handler(reg('utility'), {}, ctx);
    expect(error).toHaveBeenCalledWith(
      'tool_orchestrator.registration.handler_failed',
      expect.objectContaining({ name: 'utility', error: 'boom' })
    );
    expect(ctx.ack).toHaveBeenCalledTimes(1);
  });
});
