import * as net from 'net';
import { closeLoopbackServers, loopbackClient } from './support/loopback-client';

describe('loopbackClient (test support)', () => {
  afterEach(() => closeLoopbackServers());

  const recorder = () => {
    const seen: Array<{ local: string | undefined; port: number | undefined }> = [];
    const app = (req: import('http').IncomingMessage, res: import('http').ServerResponse) => {
      seen.push({ local: req.socket.localAddress, port: req.socket.localPort });
      res.end('ok');
    };
    return { app, seen };
  };

  it('serves the very first request, made right after creation, on 127.0.0.1 and not on the wildcard address', async () => {
    const { app, seen } = recorder();
    const res = await (await loopbackClient(app)).get('/');
    expect(res.status).toBe(200);
    // A wildcard listener reports '::ffff:127.0.0.1' (or '::1'); only a loopback bind reports a plain '127.0.0.1'.
    expect(seen.map((s) => s.local)).toEqual(['127.0.0.1']);
  });

  it('every later request of the app uses the same server', async () => {
    const { app, seen } = recorder();
    const a = await loopbackClient(app);
    const b = await loopbackClient(app);
    await a.get('/1');
    await b.get('/2');
    expect(seen).toHaveLength(2);
    expect(seen[0].port).toBe(seen[1].port);
  });

  it('callers that start at the same time share one server', async () => {
    const { app, seen } = recorder();
    const [a, b, c] = await Promise.all([loopbackClient(app), loopbackClient(app), loopbackClient(app)]);
    await Promise.all([a.get('/'), b.get('/'), c.get('/')]);
    expect(new Set(seen.map((s) => s.port)).size).toBe(1);
  });

  it('different apps get different servers', async () => {
    const one = recorder();
    const two = recorder();
    await (await loopbackClient(one.app)).get('/');
    await (await loopbackClient(two.app)).get('/');
    expect(one.seen[0].port).not.toBe(two.seen[0].port);
  });

  it('closing stops the server: its port refuses connections afterwards', async () => {
    const { app, seen } = recorder();
    await (await loopbackClient(app)).get('/');
    const port = seen[0].port as number;
    await closeLoopbackServers();
    const code = await new Promise<string>((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve('connected'); });
      socket.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
    });
    expect(code).toBe('ECONNREFUSED');
  });

  it('closing one app leaves the others running', async () => {
    const one = recorder();
    const two = recorder();
    await (await loopbackClient(one.app)).get('/');
    await (await loopbackClient(two.app)).get('/');
    await closeLoopbackServers(one.app);
    const res = await (await loopbackClient(two.app)).get('/again');
    expect(res.status).toBe(200);
    expect(two.seen).toHaveLength(2);
    expect(two.seen[0].port).toBe(two.seen[1].port);
  });
});
