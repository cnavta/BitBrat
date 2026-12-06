/** llm-bot tool-list refresh on tool lifecycle events v2 (Sprint 72, BL-013). */
import { wireToolListRefresh, TOOL_REFRESH_QUEUE } from '../tool-refresh';
import { buildServiceEvent } from '../../../common/events/service-event';

const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn() };

const toolEvent = (eventType: 'registered' | 'updated' | 'removed', toolId: string) => buildServiceEvent({
  service: 'tool-orchestrator',
  type: `tool.${eventType}.v2`,
  correlationId: 'req-1',
  at: '2026-12-04T16:00:00.000Z',
  payload: eventType === 'registered'
    ? { eventType, eventId: `e-${toolId}`, toolId, origin: 'ext-fixture', trigger: 'import', canonicalName: 'ext-fixture.echo', description: '', inputSchema: {}, namespaces: ['external'], source: { type: 'mcp' }, status: 'active', registeredAt: 't', registeredBy: 'tool-orchestrator' }
    : eventType === 'updated'
      ? { eventType, eventId: `e-${toolId}`, toolId, trigger: 'external.unreachable', changes: [{ field: 'status', oldValue: 'active', newValue: 'degraded' }], updatedAt: 't', updatedBy: 'tool-orchestrator' }
      : { eventType, eventId: `e-${toolId}`, toolId, trigger: 'import', reason: 'r', removedAt: 't', removedBy: 'tool-orchestrator' },
});

describe('wireToolListRefresh', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); });
  afterEach(() => jest.useRealTimers());

  it('does not subscribe when tool lifecycle events are off', async () => {
    const onMessage = jest.fn();
    await expect(wireToolListRefresh({ enabled: false, onMessage, refresh: jest.fn(), logger })).resolves.toBeUndefined();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('subscribes to registered/updated/removed v2 with explicit ack on a shared queue', async () => {
    const onMessage = jest.fn(async () => undefined);
    await wireToolListRefresh({ enabled: true, onMessage, refresh: jest.fn(), logger });
    expect(onMessage.mock.calls.map(([cfg]: any[]) => cfg)).toEqual([
      { destination: 'internal.tool.registered.v2', queue: TOOL_REFRESH_QUEUE, ack: 'explicit' },
      { destination: 'internal.tool.updated.v2', queue: TOOL_REFRESH_QUEUE, ack: 'explicit' },
      { destination: 'internal.tool.removed.v2', queue: TOOL_REFRESH_QUEUE, ack: 'explicit' },
    ]);
  });

  it('a burst of tool events (an import of several tools) leads to exactly one re-list; every delivery is acked', async () => {
    const handlers: Record<string, any> = {};
    const onMessage = jest.fn(async (cfg: any, h: any) => { handlers[cfg.destination] = h; });
    const refresh = jest.fn(async () => ({ ok: true, total: 5 }));
    const refresher = await wireToolListRefresh({ enabled: true, onMessage, refresh, logger, debounceMs: 5000 });
    const acks: jest.Mock[] = [];
    for (const [topic, type, id] of [
      ['internal.tool.registered.v2', 'registered', 'mcp:ext-fixture/echo'],
      ['internal.tool.registered.v2', 'registered', 'mcp:ext-fixture/add'],
      ['internal.tool.removed.v2', 'removed', 'mcp:ext-fixture/old'],
      ['internal.tool.updated.v2', 'updated', 'mcp:ext-fixture/echo'],
    ] as const) {
      const ack = jest.fn();
      acks.push(ack);
      await handlers[topic](toolEvent(type, id), {}, { ack });
    }
    expect(acks.every((a) => a.mock.calls.length === 1)).toBe(true);
    await jest.advanceTimersByTimeAsync(5000);
    expect(refresh).toHaveBeenCalledTimes(1);
    refresher?.stop();
  });

  it('ignores (and acks) a delivery that is not a v2 tool event', async () => {
    const handlers: Record<string, any> = {};
    const refresh = jest.fn(async () => ({ ok: true }));
    await wireToolListRefresh({ enabled: true, onMessage: async (cfg: any, h: any) => { handlers[cfg.destination] = h; }, refresh, logger, debounceMs: 10 });
    const ack = jest.fn();
    await handlers['internal.tool.registered.v2']({ v: '1', eventType: 'registered' }, {}, { ack });
    expect(ack).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(100);
    expect(refresh).not.toHaveBeenCalled();
  });
});
