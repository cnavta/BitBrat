/**
 * BitLifecycleCoordinator tests (Sprint 70).
 * BL-005: internal.bit.started.v1 handling.
 */
import {
  BitLifecycleCoordinator,
  BIT_REGISTRY_COLLECTION,
  SERVER_REGISTRY_COLLECTION,
  TOOL_REGISTRY_COLLECTION,
} from '../bit-lifecycle-coordinator';
import { FakeDocumentStore } from '../__fixtures__/fake-document-store';
import { INTERNAL_BIT_STARTED_V1, type BitStartedEventV1 } from '../../../../../types/events';

const SELF = 'tool-orchestrator';

function started(bitName: string, instanceId: string, timestamp: string, over: Partial<BitStartedEventV1> = {}): BitStartedEventV1 {
  return {
    v: '1',
    eventType: 'started',
    correlationId: `bit-${bitName}-${instanceId}-started`,
    instanceId,
    bitName,
    bitCategory: 'platform',
    bitProfile: 'core',
    mcpExposure: 'platform-only',
    host: `${bitName}.bitbrat.local`,
    port: 3000,
    mcpEndpoint: `http://${bitName}.bitbrat.local:3000/mcp`,
    healthEndpoint: `http://${bitName}:3000/healthz`,
    timestamp,
    mcpCapabilities: { tools: 3, resources: 0, prompts: 0 },
    ...over,
  };
}

function tool(id: string, origin: string, status: string, lifecycle?: Record<string, unknown>) {
  return {
    id,
    canonicalName: id.split('/').pop(),
    status,
    sourceMetadata: { mcpServer: { name: origin } },
    ...(lifecycle && { lifecycle }),
  };
}

describe('BitLifecycleCoordinator', () => {
  let store: FakeDocumentStore;
  let upsert: jest.Mock;
  let reloadTools: jest.Mock;
  let logger: { info: jest.Mock; warn: jest.Mock; debug: jest.Mock; error: jest.Mock };
  let coordinator: BitLifecycleCoordinator;
  const NOW = new Date('2026-12-01T00:00:00.000Z');

  beforeEach(() => {
    store = new FakeDocumentStore();
    // Real DocumentStoreMcpServerStore semantics: merge upsert into service_registry
    upsert = jest.fn((name: string, doc: any) => store.set(SERVER_REGISTRY_COLLECTION, name, doc, true));
    reloadTools = jest.fn().mockResolvedValue(undefined);
    logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
    coordinator = new BitLifecycleCoordinator({
      store,
      mcpServerStore: { upsert, watch: () => () => {} },
      logger,
      isSelf: (name) => name === SELF,
      reloadTools,
      now: () => NOW,
    });
  });

  describe('BL-005 handleStarted', () => {
    it('rejects invalid payloads without side effects', async () => {
      expect(await coordinator.handleStarted({ v: '1', eventType: 'started' })).toBe('invalid');
      expect(await coordinator.handleStarted({ ...started('utility', 'i1', '2026-11-30T10:00:00Z'), eventType: 'stopped', metadata: { reason: 'x', graceful: true } })).toBe('invalid');
      expect(store.collections.size).toBe(0);
      expect(upsert).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith('bit_lifecycle.invalid_event', expect.anything());
    });

    it('skips its own started event (circular-import guard)', async () => {
      expect(await coordinator.handleStarted(started(SELF, 'i1', '2026-11-30T10:00:00Z'))).toBe('self');
      expect(store.peek(BIT_REGISTRY_COLLECTION, SELF)).toBeUndefined();
      expect(upsert).not.toHaveBeenCalled();
    });

    it('first sighting: records the Bit and creates an active server record', async () => {
      const e = started('utility', 'i1', '2026-11-30T10:00:00.000Z');
      expect(await coordinator.handleStarted(e)).toBe('registered');

      expect(store.peek(BIT_REGISTRY_COLLECTION, 'utility')).toEqual({
        bitName: 'utility',
        instanceId: 'i1',
        category: 'platform',
        profile: 'core',
        mcpExposure: 'platform-only',
        host: 'utility.bitbrat.local',
        port: 3000,
        mcpEndpoint: 'http://utility.bitbrat.local:3000/mcp',
        healthEndpoint: 'http://utility:3000/healthz',
        status: 'active',
        startedAt: '2026-11-30T10:00:00.000Z',
        restartCount: 0,
        lastEventAt: '2026-11-30T10:00:00.000Z',
        createdAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
      });
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert).toHaveBeenCalledWith('utility', expect.objectContaining({
        name: 'utility',
        transport: 'sse',
        url: 'http://utility.bitbrat.local:3000/mcp',
        status: 'active',
        discoverySource: INTERNAL_BIT_STARTED_V1,
        correlationId: e.correlationId,
        lifecycleInstanceId: 'i1',
      }));
      expect(reloadTools).not.toHaveBeenCalled();
    });

    it('first sighting: does not rewrite a matching active record from the registration path (no double reconnect)', async () => {
      store.seed(SERVER_REGISTRY_COLLECTION, 'utility', {
        name: 'utility', url: 'http://utility.bitbrat.local:3000/mcp', status: 'active', transport: 'sse',
        discoverySource: 'internal.mcp.registration.v1', env: { Authorization: 'Bearer ${MCP_AUTH_TOKEN}' },
      });
      expect(await coordinator.handleStarted(started('utility', 'i1', '2026-11-30T10:00:00Z'))).toBe('registered');
      expect(upsert).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith('bit_lifecycle.server_record_current', expect.anything());
    });

    it('first sighting: reactivates an inactive server record, preserving registration-owned fields', async () => {
      store.seed(SERVER_REGISTRY_COLLECTION, 'utility', {
        name: 'utility', url: 'http://utility.bitbrat.local:3000/mcp', status: 'inactive', requiredRoles: ['admin'],
      });
      await coordinator.handleStarted(started('utility', 'i1', '2026-11-30T10:00:00Z'));
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(store.peek(SERVER_REGISTRY_COLLECTION, 'utility')).toEqual(expect.objectContaining({
        status: 'active', requiredRoles: ['admin'], discoverySource: INTERNAL_BIT_STARTED_V1,
      }));
    });

    it('redelivery of the same instance is a no-op (idempotent)', async () => {
      const e = started('utility', 'i1', '2026-11-30T10:00:00Z');
      await coordinator.handleStarted(e);
      const before = store.peek(BIT_REGISTRY_COLLECTION, 'utility');
      expect(await coordinator.handleStarted(e)).toBe('duplicate');
      expect(store.peek(BIT_REGISTRY_COLLECTION, 'utility')).toEqual(before);
      expect(upsert).toHaveBeenCalledTimes(1);
    });

    it('restart: detects new instance, forces server record write, reactivates only lifecycle-deprecated tools', async () => {
      await coordinator.handleStarted(started('utility', 'i1', '2026-11-30T10:00:00Z'));
      // Simulate BL-006 having stopped i1, plus unrelated tools
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:utility/bit.health', tool('mcp:utility/bit.health', 'utility', 'deprecated', { deprecatedBy: 'bit.stopped', instanceId: 'i1' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:counter.get', tool('mcp:counter.get', 'utility', 'deprecated', { deprecatedBy: 'bit.stopped', instanceId: 'i1' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:legacy.thing', tool('mcp:legacy.thing', 'utility', 'deprecated')); // manual deprecation
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:reflex/bit.health', tool('mcp:reflex/bit.health', 'reflex', 'deprecated', { deprecatedBy: 'bit.stopped' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:utility/bit.info', tool('mcp:utility/bit.info', 'utility', 'active'));

      expect(await coordinator.handleStarted(started('utility', 'i2', '2026-11-30T11:00:00Z'))).toBe('restarted');

      const reg = store.peek(BIT_REGISTRY_COLLECTION, 'utility');
      expect(reg).toEqual(expect.objectContaining({ instanceId: 'i2', previousInstanceId: 'i1', restartCount: 1, status: 'active' }));
      expect(logger.info).toHaveBeenCalledWith('bit_lifecycle.restart_detected', expect.objectContaining({
        bitName: 'utility', instanceId: 'i2', previousInstanceId: 'i1',
      }));
      expect(upsert).toHaveBeenCalledTimes(2); // forced even though the record already matches

      expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:utility/bit.health')).toEqual(expect.objectContaining({
        status: 'active', lifecycle: { instanceId: 'i2', reactivatedAt: NOW.toISOString() },
      }));
      expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:counter.get').status).toBe('active');
      expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:legacy.thing').status).toBe('deprecated');
      expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:reflex/bit.health').status).toBe('deprecated');
      expect(store.batches).toHaveLength(1);
      expect(store.batches[0].map((op) => op.id).sort()).toEqual(['mcp:counter.get', 'mcp:utility/bit.health']);
      expect(reloadTools).toHaveBeenCalledTimes(1);
    });

    it('restart clears the previous instance stop fields (full replace)', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', {
        bitName: 'utility', instanceId: 'i1', status: 'stopped', startedAt: '2026-11-30T10:00:00Z',
        stoppedAt: '2026-11-30T10:30:00Z', stopReason: 'signal:SIGTERM', restartCount: 4, createdAt: '2026-01-01T00:00:00Z',
      });
      await coordinator.handleStarted(started('utility', 'i2', '2026-11-30T11:00:00Z'));
      const reg = store.peek(BIT_REGISTRY_COLLECTION, 'utility');
      expect(reg).not.toHaveProperty('stoppedAt');
      expect(reg).not.toHaveProperty('stopReason');
      expect(reg).toEqual(expect.objectContaining({ restartCount: 5, createdAt: '2026-01-01T00:00:00Z' }));
    });

    it('ignores a late started from an older instance (D6)', async () => {
      await coordinator.handleStarted(started('utility', 'i2', '2026-11-30T11:00:00Z'));
      const before = store.peek(BIT_REGISTRY_COLLECTION, 'utility');
      expect(await coordinator.handleStarted(started('utility', 'i1', '2026-11-30T10:00:00Z'))).toBe('stale');
      expect(store.peek(BIT_REGISTRY_COLLECTION, 'utility')).toEqual(before);
      expect(logger.warn).toHaveBeenCalledWith('bit_lifecycle.stale_start_ignored', expect.objectContaining({ currentInstanceId: 'i2' }));
    });

    it('MCP-disabled Bit: recorded in bit_registry only', async () => {
      const e = started('oauth-flow', 'i1', '2026-11-30T10:00:00Z', { mcpExposure: 'none', mcpEndpoint: undefined, mcpCapabilities: undefined });
      expect(await coordinator.handleStarted(e)).toBe('registered');
      expect(store.peek(BIT_REGISTRY_COLLECTION, 'oauth-flow')).toEqual(expect.objectContaining({ mcpExposure: 'none', status: 'active' }));
      expect(store.peek(BIT_REGISTRY_COLLECTION, 'oauth-flow')).not.toHaveProperty('mcpEndpoint');
      expect(upsert).not.toHaveBeenCalled();
    });
  });
});
