/**
 * event.send forwards nested raw properties (Sprint 385, BL-002).
 *
 * Goes through ToolRouter.callTool, as an MCP client does: the router parses JSON-string arguments and
 * validates them with the tool's schema, and that validation used to strip unknown nested keys.
 */
import { ToolRouter } from '../../tool-router';
import { eventSendTool } from '../../tools/messaging';

const fullEvent = () => ({
  type: 'system.twitch.follow',
  message: { id: 'm-1', role: 'user', text: 'hi', language: 'en', rawPlatformPayload: { badges: ['vip'], user: { login: 'viewer' } } },
  ingress: { connector: 'twitch', source: 'ingress.twitch', ingressAt: '2026-01-01T00:00:00.000Z', channel: '#bitbrat', shard: 'shard-7' },
  identity: {
    external: { id: '42', platform: 'twitch', displayName: 'Viewer', roles: ['vip'], metadata: { login: 'viewer' } },
    user: { id: 'u-1' },
  },
  egress: { destination: 'twitch', connector: 'twitch', type: 'event', channel: '#bitbrat', metadata: { format: 'json' } },
  externalEvent: { id: 'evt-1', kind: 'channel.follow', rawPayload: { user_id: '42', nested: { deep: [1] } } },
  qos: { tracer: true },
  metadata: { tenant: 'x' },
});

describe('event.send raw property retention', () => {
  const logger: any = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  let sendEvent: jest.Mock;
  let call: (event: unknown) => Promise<any>;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    sendEvent = jest.fn(async () => null);
    const router = new ToolRouter({} as any, logger);
    router.registerTool(eventSendTool);
    const connection: any = { name: 'local', gateway: { client: { isClientConnected: () => true, sendEvent } } };
    call = (event) => router.callTool('event.send', { event, waitForResponse: false }, connection);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['an object', () => fullEvent()],
    ['a JSON string', () => JSON.stringify(fullEvent())],
  ])('forwards every property of %s', async (_label, input) => {
    const result = await call(input());
    expect(result.isError).toBeUndefined();
    expect(sendEvent).toHaveBeenCalledTimes(1);
    expect(sendEvent.mock.calls[0][0].event).toEqual(fullEvent());
  });

  it.each([
    ['an unknown message role', { message: { id: '1', role: 'wizard' } }],
    ['a message without id', { message: { role: 'user' } }],
    ['an ingress without source', { ingress: { connector: 'api' } }],
    ['an identity without external', { identity: { user: { id: 'u' } } }],
    ['an external identity without platform', { identity: { external: { id: '1' } } }],
    ['an egress without connector', { egress: { destination: 'x' } }],
  ])('still rejects %s', async (_label, part) => {
    await expect(call({ type: 'chat.message.v1', ...part })).rejects.toThrow(/Invalid arguments/);
    expect(sendEvent).not.toHaveBeenCalled();
  });
});
