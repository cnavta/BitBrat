/**
 * ToolEventPublisher (Sprint 71, BL-009, D7): payloads, emission map, fail-open, flag gating, and
 * end-to-end emission from the lifecycle coordinator / heartbeat monitor (one event per tool, after write).
 */
import * as fs from 'fs';
import * as path from 'path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { ToolEventPublisher } from '../tool-event-publisher';
import {
  BitLifecycleCoordinator,
  BIT_REGISTRY_COLLECTION,
  TOOL_REGISTRY_COLLECTION,
  type ToolTransitionBatch,
} from '../../lifecycle/bit-lifecycle-coordinator';
import { FakeDocumentStore } from '../../lifecycle/__fixtures__/fake-document-store';
import {
  INTERNAL_TOOL_DEPRECATED_V1,
  INTERNAL_TOOL_REGISTERED_V1,
  INTERNAL_TOOL_REMOVED_V1,
  INTERNAL_TOOL_UPDATED_V1,
  isToolLifecycleEventV1,
  type BitHeartbeatEventV1,
  type BitStoppedEventV1,
} from '../../../../../types/events';
import type { ToolRegistryDocument } from '../../types';

const schema = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../../documentation/schemas/tool-lifecycle-event.v1.json'), 'utf8'));
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

type Sent = { topic: string; payload: any };
const NOW = new Date('2026-12-02T12:00:00.000Z');

function makePublisher(opts: { enabled?: boolean; publish?: (t: string, p: any) => Promise<void>; timeoutMs?: number } = {}) {
  const sent: Sent[] = [];
  const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn() };
  const publish = jest.fn(opts.publish ?? (async (topic: string, payload: any) => { sent.push({ topic, payload }); }));
  const publisher = new ToolEventPublisher({
    publish, enabled: () => opts.enabled ?? true, logger, timeoutMs: opts.timeoutMs ?? 3000, now: () => NOW,
  });
  return { publisher, publish, sent, logger };
}

const expectValid = (payload: any) => {
  expect(isToolLifecycleEventV1(payload)).toBe(true);
  expect(validateSchema(payload)).toBe(true);
};

const registryDoc = (over: Partial<ToolRegistryDocument> = {}): ToolRegistryDocument => ({
  id: 'mcp:get_current_time', canonicalName: 'get_current_time', description: 'time', source: 'mcp',
  sourceMetadata: { mcpServer: { name: 'utility' } }, inputSchema: { type: 'object', properties: {} },
  namespaces: ['utility'],
  rbac: { userRoles: { required: [], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
  config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } }, health: { status: 'healthy' },
  status: 'active', tags: [], relatedTools: [], importedAt: NOW, lastUpdatedAt: NOW, ...over,
});

const batch = (over: Partial<ToolTransitionBatch>): ToolTransitionBatch => ({
  bitName: 'utility', instanceId: 'i1', trigger: 'heartbeat.timeout', correlationId: 'heartbeat-timeout-utility-i1-1',
  to: 'degraded', reason: 'No heartbeat from utility for 95s (timeout 90s)', at: NOW.toISOString(),
  tools: [{ id: 'mcp:a', from: 'active', origin: 'utility' }, { id: 'mcp:b', from: 'active', origin: 'utility' }],
  ...over,
});

describe('ToolEventPublisher (BL-009)', () => {
  describe('payloads', () => {
    it('registered: valid payload on internal.tool.registered.v1', async () => {
      const { publisher, sent } = makePublisher();
      expect(await publisher.publishRegistered(registryDoc())).toBe(true);
      expect(sent).toHaveLength(1);
      expect(sent[0].topic).toBe(INTERNAL_TOOL_REGISTERED_V1);
      expect(sent[0].payload).toMatchObject({
        v: '1', eventType: 'registered', toolId: 'mcp:get_current_time', origin: 'utility', trigger: 'discovery',
        canonicalName: 'get_current_time', namespaces: ['utility'], source: { type: 'mcp', name: 'utility' },
        status: 'active', registeredAt: NOW.toISOString(), registeredBy: 'tool-orchestrator',
        correlationId: expect.stringMatching(/^tool-registered-/),
      });
      expectValid(sent[0].payload);
    });

    it('registered: tolerates missing namespaces/description/inputSchema and compositions without origin', async () => {
      const { publisher, sent } = makePublisher();
      await publisher.publishRegistered(registryDoc({
        id: 'grockle', source: 'composition', sourceMetadata: {}, namespaces: undefined, description: undefined, inputSchema: undefined,
      }));
      expect(sent[0].payload).not.toHaveProperty('origin');
      expectValid(sent[0].payload);
    });

    it('heartbeat timeout publishes tool.updated.v1 (status active->degraded), NOT tool.deprecated.v1', async () => {
      const { publisher, sent } = makePublisher();
      expect(await publisher.publishTransitionBatch(batch({}))).toBe(2);
      expect(sent.map((s) => s.topic)).toEqual([INTERNAL_TOOL_UPDATED_V1, INTERNAL_TOOL_UPDATED_V1]);
      expect(sent.some((s) => s.topic === INTERNAL_TOOL_DEPRECATED_V1)).toBe(false);
      expect(sent[0].payload).toMatchObject({
        eventType: 'updated', toolId: 'mcp:a', origin: 'utility', trigger: 'heartbeat.timeout',
        correlationId: 'heartbeat-timeout-utility-i1-1',
        changes: [{ field: 'status', oldValue: 'active', newValue: 'degraded' }],
        reason: 'No heartbeat from utility for 95s (timeout 90s)', updatedAt: NOW.toISOString(), updatedBy: 'tool-orchestrator',
      });
      sent.forEach((s) => expectValid(s.payload));
      expect(new Set(sent.map((s) => s.payload.eventId)).size).toBe(2);
    });

    it('bit.stopped publishes one tool.deprecated.v1 per tool, correlated to the stopped event', async () => {
      const { publisher, sent } = makePublisher();
      await publisher.publishTransitionBatch(batch({
        trigger: 'bit.stopped', to: 'deprecated', correlationId: 'bit-utility-i1-stopped', reason: 'Source Bit stopped: signal:SIGTERM',
        tools: [{ id: 'mcp:a', from: 'active', origin: 'utility' }, { id: 'mcp:b', from: 'degraded', origin: 'utility' }],
      }));
      expect(sent.map((s) => s.topic)).toEqual([INTERNAL_TOOL_DEPRECATED_V1, INTERNAL_TOOL_DEPRECATED_V1]);
      expect(sent[1].payload).toMatchObject({
        eventType: 'deprecated', toolId: 'mcp:b', trigger: 'bit.stopped', correlationId: 'bit-utility-i1-stopped',
        reason: 'Source Bit stopped: signal:SIGTERM', deprecatedAt: NOW.toISOString(),
      });
      sent.forEach((s) => expectValid(s.payload));
    });

    it.each([
      ['restart reactivation', 'bit.started', 'deprecated'],
      ['heartbeat recovery', 'bit.heartbeat', 'degraded'],
      ['restart recovery', 'bit.started', 'degraded'],
    ])('%s publishes tool.updated.v1 back to active', async (_l, trigger, from) => {
      const { publisher, sent } = makePublisher();
      await publisher.publishTransitionBatch(batch({ trigger: trigger as any, to: 'active', tools: [{ id: 'mcp:a', from: from as any }] }));
      expect(sent).toHaveLength(1);
      expect(sent[0].topic).toBe(INTERNAL_TOOL_UPDATED_V1);
      expect(sent[0].payload.changes).toEqual([{ field: 'status', oldValue: from, newValue: 'active' }]);
      expect(sent[0].payload.origin).toBe('utility'); // falls back to the batch's Bit
      expectValid(sent[0].payload);
    });

    it('removed: valid payload on internal.tool.removed.v1', async () => {
      const { publisher, sent } = makePublisher();
      await publisher.publishRemoved({ id: 'grockle' }, { reason: 'composition deleted (version 1)', removedBy: 'admin', trigger: 'admin' });
      expect(sent[0].topic).toBe(INTERNAL_TOOL_REMOVED_V1);
      expect(sent[0].payload).toMatchObject({ eventType: 'removed', toolId: 'grockle', trigger: 'admin', removedBy: 'admin', removedAt: NOW.toISOString() });
      expect(sent[0].payload).not.toHaveProperty('origin');
      expectValid(sent[0].payload);
    });
  });

  describe('flag and failure handling', () => {
    it('flag off: no publisher calls for any event type', async () => {
      const { publisher, publish } = makePublisher({ enabled: false });
      expect(await publisher.publishRegistered(registryDoc())).toBe(false);
      expect(await publisher.publishTransitionBatch(batch({}))).toBe(0);
      expect(await publisher.publishRemoved({ id: 'x' }, { reason: 'r', removedBy: 'admin', trigger: 'admin' })).toBe(false);
      expect(publish).not.toHaveBeenCalled();
    });

    it('fail-open: a rejecting publish is logged and never thrown', async () => {
      const { publisher, logger } = makePublisher({ publish: async () => { throw new Error('bus down'); } });
      await expect(publisher.publishTransitionBatch(batch({}))).resolves.toBe(0);
      expect(logger.warn).toHaveBeenCalledWith('tool_events.publish_failed', expect.objectContaining({ error: 'bus down', toolId: 'mcp:a' }));
    });

    it('fail-open: a hanging publish is bounded by the timeout (batch publishes in parallel)', async () => {
      const { publisher, logger } = makePublisher({ publish: () => new Promise<void>(() => undefined), timeoutMs: 30 });
      const started = Date.now();
      await expect(publisher.publishTransitionBatch(batch({
        tools: Array.from({ length: 10 }, (_, i) => ({ id: `mcp:t${i}`, from: 'active' as const })),
      }))).resolves.toBe(0);
      expect(Date.now() - started).toBeLessThan(1000); // one timeout, not ten
      expect(logger.warn).toHaveBeenCalledWith('tool_events.publish_failed', expect.objectContaining({ error: 'publish timed out after 30ms' }));
    });

    it('never sends a payload that fails the guard', async () => {
      const { publisher, publish, logger } = makePublisher();
      expect(await publisher.publishRemoved({ id: '' }, { reason: 'r', removedBy: 'admin', trigger: 'admin' })).toBe(false);
      expect(publish).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith('tool_events.invalid_payload_skipped', expect.anything());
    });
  });
});

describe('Tool events from lifecycle transitions (BL-009 emission map, end to end)', () => {
  let store: FakeDocumentStore;
  let sent: Sent[];
  let coordinator: BitLifecycleCoordinator;
  let nowMs: number;

  const stopped: BitStoppedEventV1 = {
    v: '1', eventType: 'stopped', correlationId: 'bit-utility-i1-stopped', instanceId: 'i1', bitName: 'utility',
    bitCategory: 'platform', bitProfile: 'core', mcpExposure: 'platform-only', host: 'h', port: 3000,
    mcpEndpoint: 'http://utility.bitbrat.local:3000/mcp', healthEndpoint: 'x', timestamp: NOW.toISOString(),
    metadata: { reason: 'signal:SIGTERM', graceful: true },
  };

  beforeEach(() => {
    nowMs = NOW.getTime();
    store = new FakeDocumentStore();
    sent = [];
    const publisher = new ToolEventPublisher({
      // Record the registry state at publish time to prove the write happened first.
      publish: async (topic, payload) => { sent.push({ topic, payload: { ...payload, _statusAtPublish: store.peek(TOOL_REGISTRY_COLLECTION, payload.toolId)?.status } }); },
      enabled: () => true,
      logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });
    coordinator = new BitLifecycleCoordinator({
      store,
      mcpServerStore: { upsert: jest.fn(), watch: () => () => {} },
      logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
      isSelf: () => false,
      selfName: 'tool-orchestrator',
      reloadTools: jest.fn().mockResolvedValue(undefined),
      onToolTransitions: (b) => publisher.publishTransitionBatch(b).then(() => undefined),
      now: () => new Date(nowMs),
    });
    store.seed(BIT_REGISTRY_COLLECTION, 'utility', {
      bitName: 'utility', instanceId: 'i1', status: 'active', startedAt: new Date(nowMs - 3_600_000).toISOString(),
      heartbeatIntervalMs: 30000, lastHeartbeatAt: new Date(nowMs - 95_000).toISOString(), restartCount: 0,
      mcpEndpoint: 'http://utility.bitbrat.local:3000/mcp',
    });
    for (const id of ['mcp:a', 'mcp:b', 'mcp:c']) {
      store.seed(TOOL_REGISTRY_COLLECTION, id, { id, status: 'active', sourceMetadata: { mcpServer: { name: 'utility' } } });
    }
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:off', { id: 'mcp:off', status: 'disabled', sourceMetadata: { mcpServer: { name: 'utility' } } });
  });

  it('degrade -> recover -> stop: exactly one event per affected tool per transition, each after its write', async () => {
    expect(await coordinator.degradeIfSilent('utility', { instanceId: 'i1', baseTimeoutMs: 90_000 })).toBe('degraded');
    expect(sent.map((s) => [s.topic, s.payload.toolId, s.payload._statusAtPublish])).toEqual([
      [INTERNAL_TOOL_UPDATED_V1, 'mcp:a', 'degraded'],
      [INTERNAL_TOOL_UPDATED_V1, 'mcp:b', 'degraded'],
      [INTERNAL_TOOL_UPDATED_V1, 'mcp:c', 'degraded'],
    ]);

    sent.length = 0;
    const hb: BitHeartbeatEventV1 = {
      ...stopped, eventType: 'heartbeat', correlationId: 'bit-utility-i1-heartbeat-9', heartbeatIntervalMs: 30000,
      timestamp: new Date(nowMs - 1000).toISOString(), metadata: { uptime: 1, health: 'healthy', toolCount: 3 },
    } as BitHeartbeatEventV1;
    expect(await coordinator.handleHeartbeat(hb)).toBe('recovered');
    expect(sent).toHaveLength(3);
    expect(sent.every((s) => s.topic === INTERNAL_TOOL_UPDATED_V1 && s.payload._statusAtPublish === 'active'
      && s.payload.correlationId === 'bit-utility-i1-heartbeat-9' && s.payload.trigger === 'bit.heartbeat')).toBe(true);

    sent.length = 0;
    expect(await coordinator.handleStopped(stopped)).toBe('stopped');
    expect(sent).toHaveLength(3); // disabled tool excluded
    expect(sent.every((s) => s.topic === INTERNAL_TOOL_DEPRECATED_V1 && s.payload._statusAtPublish === 'deprecated'
      && s.payload.correlationId === 'bit-utility-i1-stopped')).toBe(true);
  });

  it('a failed registry write publishes nothing', async () => {
    jest.spyOn(store, 'batch').mockRejectedValue(new Error('db down'));
    await expect(coordinator.handleStopped(stopped)).rejects.toThrow('db down');
    expect(sent).toHaveLength(0);
  });
});
