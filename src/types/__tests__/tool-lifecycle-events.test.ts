import * as fs from 'fs';
import * as path from 'path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import {
  INTERNAL_BIT_HEARTBEAT_V1,
  INTERNAL_TOOL_REGISTERED_V1,
  INTERNAL_TOOL_UPDATED_V1,
  INTERNAL_TOOL_DEPRECATED_V1,
  INTERNAL_TOOL_REMOVED_V1,
  TOOL_LIFECYCLE_TOPICS,
  BitHeartbeatEventV1,
  BitStartedEventV1,
  ToolRegisteredEventV1,
  ToolUpdatedEventV1,
  ToolDeprecatedEventV1,
  ToolRemovedEventV1,
  isBitLifecycleEventV1,
  isBitHeartbeatEventV1,
  isToolLifecycleEventV1,
} from '../events';

const repoRoot = path.resolve(__dirname, '../../..');
function loadSchema(name: string) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'documentation/schemas', name), 'utf8'));
}
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateBit = ajv.compile(loadSchema('bit-lifecycle-event.v1.json'));
const validateTool = ajv.compile(loadSchema('tool-lifecycle-event.v1.json'));

const ts = '2026-12-02T17:00:00.000Z';

describe('Bit heartbeat contract (Sprint 71, BL-002)', () => {
  const heartbeat: BitHeartbeatEventV1 = {
    v: '1',
    eventType: 'heartbeat',
    correlationId: 'bit-utility-1f0c-heartbeat-3',
    instanceId: '1f0c',
    bitName: 'utility',
    bitCategory: 'platform',
    bitProfile: 'core',
    mcpExposure: 'platform-only',
    host: 'utility.bitbrat.local',
    port: 3000,
    mcpEndpoint: 'http://utility.bitbrat.local:3000/mcp',
    healthEndpoint: 'http://utility:3000/healthz',
    timestamp: ts,
    heartbeatIntervalMs: 30000,
    metadata: { uptime: 90000, health: 'healthy', toolCount: 25 },
  };

  it('keeps the reserved topic name', () => {
    expect(INTERNAL_BIT_HEARTBEAT_V1).toBe('internal.bit.heartbeat.v1');
  });

  it('accepts a valid heartbeat (base and strict guards, JSON schema)', () => {
    expect(isBitLifecycleEventV1(heartbeat)).toBe(true);
    expect(isBitHeartbeatEventV1(heartbeat)).toBe(true);
    expect(validateBit(heartbeat)).toBe(true);
  });

  it('accepts the BL-013 additive fields instanceStartedAt and mcpAuth on heartbeats', () => {
    const extended = { ...heartbeat, instanceStartedAt: '2026-12-02T16:00:00.000Z', mcpAuth: 'bearer' as const };
    expect(isBitHeartbeatEventV1(extended)).toBe(true);
    expect(validateBit(extended)).toBe(true);
    expect(validateBit({ ...extended, instanceStartedAt: 'yesterday' })).toBe(false);
  });

  it('accepts a started event that advertises heartbeatIntervalMs, and one that does not', () => {
    const started: BitStartedEventV1 = {
      ...heartbeat,
      eventType: 'started',
      correlationId: 'bit-utility-1f0c-started',
      metadata: undefined,
      mcpCapabilities: { tools: 25, resources: 0, prompts: 0 },
    };
    expect(isBitLifecycleEventV1(started)).toBe(true);
    expect(validateBit(started)).toBe(true);
    const legacy = { ...started, heartbeatIntervalMs: undefined };
    expect(isBitLifecycleEventV1(legacy)).toBe(true);
    expect(validateBit(JSON.parse(JSON.stringify(legacy)))).toBe(true);
  });

  it.each([
    ['zero interval', { ...heartbeat, heartbeatIntervalMs: 0 }],
    ['negative interval', { ...heartbeat, heartbeatIntervalMs: -5 }],
    ['string interval', { ...heartbeat, heartbeatIntervalMs: '30000' }],
    ['empty instanceStartedAt (BL-013)', { ...heartbeat, instanceStartedAt: '' }],
    ['unparseable instanceStartedAt (BL-013)', { ...heartbeat, instanceStartedAt: 'yesterday' }],
  ])('base guard rejects %s', (_label, value) => {
    expect(isBitLifecycleEventV1(value)).toBe(false);
  });

  it.each([
    ['missing interval', { ...heartbeat, heartbeatIntervalMs: undefined }],
    ['missing metadata', { ...heartbeat, metadata: undefined }],
    ['bad health', { ...heartbeat, metadata: { ...heartbeat.metadata, health: 'fine' } }],
    ['missing toolCount', { ...heartbeat, metadata: { uptime: 1, health: 'healthy' } }],
    ['non-heartbeat eventType', { ...heartbeat, eventType: 'started' }],
  ])('heartbeat guard and schema reject %s', (_label, value) => {
    expect(isBitHeartbeatEventV1(value)).toBe(false);
    if ((value as any).eventType === 'heartbeat') {
      expect(validateBit(JSON.parse(JSON.stringify(value)))).toBe(false);
    }
  });
});

describe('Tool lifecycle event contract (Sprint 71, BL-002)', () => {
  it('uses internal.tool.<verb>.v1 topic names and maps each event type to its topic', () => {
    expect(INTERNAL_TOOL_REGISTERED_V1).toBe('internal.tool.registered.v1');
    expect(INTERNAL_TOOL_UPDATED_V1).toBe('internal.tool.updated.v1');
    expect(INTERNAL_TOOL_DEPRECATED_V1).toBe('internal.tool.deprecated.v1');
    expect(INTERNAL_TOOL_REMOVED_V1).toBe('internal.tool.removed.v1');
    expect(TOOL_LIFECYCLE_TOPICS).toEqual({
      registered: INTERNAL_TOOL_REGISTERED_V1,
      updated: INTERNAL_TOOL_UPDATED_V1,
      deprecated: INTERNAL_TOOL_DEPRECATED_V1,
      removed: INTERNAL_TOOL_REMOVED_V1,
    });
  });

  const base = {
    v: '1' as const,
    eventId: '6b1d1a0e-0000-4000-8000-000000000001',
    timestamp: ts,
    toolId: 'mcp:get_current_time',
    origin: 'utility',
  };

  const registered: ToolRegisteredEventV1 = {
    ...base,
    eventType: 'registered',
    correlationId: 'tool-registered-6b1d1a0e',
    trigger: 'discovery',
    canonicalName: 'get_current_time',
    description: 'Returns the current time',
    inputSchema: { type: 'object', properties: {} },
    namespaces: ['utility'],
    source: { type: 'mcp', name: 'utility', mcpEndpoint: 'http://utility:3000/mcp' },
    status: 'active',
    registeredAt: ts,
    registeredBy: 'tool-orchestrator',
  };
  const updated: ToolUpdatedEventV1 = {
    ...base,
    eventType: 'updated',
    correlationId: 'tool-updated-6b1d1a0e',
    trigger: 'heartbeat.timeout',
    changes: [{ field: 'status', oldValue: 'active', newValue: 'degraded' }],
    reason: 'No heartbeat from utility for 95s (timeout 90s)',
    updatedAt: ts,
    updatedBy: 'tool-orchestrator',
  };
  const deprecated: ToolDeprecatedEventV1 = {
    ...base,
    eventType: 'deprecated',
    correlationId: 'bit-utility-1f0c-stopped',
    trigger: 'bit.stopped',
    reason: 'Source Bit stopped: signal:SIGTERM',
    deprecatedAt: ts,
  };
  const removed: ToolRemovedEventV1 = {
    ...base,
    eventType: 'removed',
    correlationId: 'tool-removed-6b1d1a0e',
    trigger: 'admin',
    reason: 'admin delete',
    removedAt: ts,
    removedBy: 'admin',
  };

  it.each([
    ['registered', registered],
    ['updated', updated],
    ['deprecated', deprecated],
    ['removed', removed],
  ])('accepts a valid %s event (guard and JSON schema)', (_label, value) => {
    expect(isToolLifecycleEventV1(value)).toBe(true);
    expect(validateTool(value)).toBe(true);
  });

  it('accepts a composition event without origin', () => {
    const { origin: _o, ...noOrigin } = removed;
    expect(isToolLifecycleEventV1(noOrigin)).toBe(true);
    expect(validateTool(noOrigin)).toBe(true);
  });

  // Each malformed payload must be rejected by BOTH the runtime guard and the JSON schema.
  it.each([
    ['wrong version', { ...updated, v: '2' }],
    ['unknown eventType', { ...updated, eventType: 'renamed' }],
    ['missing eventId', { ...updated, eventId: undefined }],
    ['missing correlationId', { ...updated, correlationId: '' }],
    ['missing toolId', { ...updated, toolId: undefined }],
    ['unknown trigger', { ...updated, trigger: 'cron' }],
    ['empty origin', { ...updated, origin: '' }],
    ['registered without source', { ...registered, source: undefined }],
    ['registered with bad status', { ...registered, status: 'removed' }],
    ['registered without inputSchema', { ...registered, inputSchema: undefined }],
    ['updated with empty changes', { ...updated, changes: [] }],
    ['updated change without field', { ...updated, changes: [{ oldValue: 'a', newValue: 'b' }] }],
    ['updated without updatedBy', { ...updated, updatedBy: undefined }],
    ['deprecated without reason', { ...deprecated, reason: '' }],
    ['deprecated without deprecatedAt', { ...deprecated, deprecatedAt: undefined }],
    ['removed without removedBy', { ...removed, removedBy: undefined }],
  ])('rejects %s', (_label, value) => {
    expect(isToolLifecycleEventV1(value)).toBe(false);
    expect(validateTool(JSON.parse(JSON.stringify(value)))).toBe(false);
  });

  it.each([['null', null], ['string', 'nope'], ['number', 7]])('guard rejects %s', (_l, value) => {
    expect(isToolLifecycleEventV1(value)).toBe(false);
  });
});
