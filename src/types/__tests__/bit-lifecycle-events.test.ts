import {
  INTERNAL_BIT_STARTED_V1,
  INTERNAL_BIT_STOPPED_V1,
  INTERNAL_BIT_RESTARTED_V1,
  INTERNAL_BIT_HEARTBEAT_V1,
  BitStartedEventV1,
  BitStoppedEventV1,
  isBitLifecycleEventV1,
} from '../events';

describe('Bit lifecycle event contract (Sprint 70, BL-001)', () => {
  it('uses internal.bit.<verb>.v1 topic names', () => {
    expect(INTERNAL_BIT_STARTED_V1).toBe('internal.bit.started.v1');
    expect(INTERNAL_BIT_STOPPED_V1).toBe('internal.bit.stopped.v1');
    expect(INTERNAL_BIT_RESTARTED_V1).toBe('internal.bit.restarted.v1');
    expect(INTERNAL_BIT_HEARTBEAT_V1).toBe('internal.bit.heartbeat.v1');
  });

  const started: BitStartedEventV1 = {
    v: '1',
    eventType: 'started',
    correlationId: 'bit-utility-1f0c-started',
    instanceId: '1f0c',
    bitName: 'utility',
    bitCategory: 'platform',
    bitProfile: 'core',
    mcpExposure: 'platform-only',
    host: 'utility.bitbrat.local',
    port: 3000,
    mcpEndpoint: 'http://utility.bitbrat.local:3000/mcp',
    healthEndpoint: 'http://utility:3000/healthz',
    timestamp: '2026-11-30T00:00:00.000Z',
    mcpCapabilities: { tools: 12, resources: 0, prompts: 0 },
  };

  it('accepts a valid started event', () => {
    expect(isBitLifecycleEventV1(started)).toBe(true);
  });

  it('accepts a valid stopped event without mcpEndpoint', () => {
    const stopped: BitStoppedEventV1 = {
      ...started,
      eventType: 'stopped',
      correlationId: 'bit-utility-1f0c-stopped',
      mcpExposure: 'none',
      mcpEndpoint: undefined,
      metadata: { reason: 'signal:SIGTERM', graceful: true },
    };
    expect(isBitLifecycleEventV1(stopped)).toBe(true);
  });

  it.each([
    ['null', null],
    ['string', 'nope'],
    ['wrong version', { ...started, v: '2' }],
    ['unknown eventType', { ...started, eventType: 'paused' }],
    ['missing bitName', { ...started, bitName: '' }],
    ['missing instanceId', { ...started, instanceId: undefined }],
    ['missing correlationId', { ...started, correlationId: undefined }],
    ['bad mcpExposure', { ...started, mcpExposure: 'public' }],
    ['empty mcpEndpoint', { ...started, mcpEndpoint: '' }],
    ['non-numeric port', { ...started, port: '3000' }],
  ])('rejects %s', (_label, value) => {
    expect(isBitLifecycleEventV1(value)).toBe(false);
  });
});
