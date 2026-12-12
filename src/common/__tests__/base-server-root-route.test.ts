/**
 * Sprint 75 (BL-012, D-20): `registerRootRoute`. The base constructor registers `GET /` before `setup` runs, so a
 * Bit that serves its own `/` must switch the base route off. Default true: every other Bit is unchanged.
 */
import * as http from 'http';
import request from 'supertest';
import { Bit } from '../base-server';

/**
 * One listener per app, bound to 127.0.0.1. supertest's own `request(app)` listens on the wildcard address, and in
 * some environments that port can equal a port another process holds on 127.0.0.1 (an IDE proxy here), so a request
 * reached the wrong server ("Proxy key is missing or incorrect", "socket hang up"). A loopback bind cannot collide.
 */
const loopbackServers = new Map<object, http.Server>();
const client = (app: Parameters<typeof http.createServer>[1]) => {
  let server = loopbackServers.get(app as object);
  if (!server) {
    server = http.createServer(app).listen(0, '127.0.0.1');
    loopbackServers.set(app as object, server);
  }
  return request(server);
};
const closeLoopbackServers = () => {
  for (const server of loopbackServers.values()) { server.closeAllConnections?.(); server.close(); }
  loopbackServers.clear();
};

describe('Bit registerRootRoute option (BL-012)', () => {
  const servers: Bit[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close('test');
    closeLoopbackServers();
  });
  const make = (opts: ConstructorParameters<typeof Bit>[0]) => {
    const b = new Bit(opts);
    servers.push(b);
    return b;
  };

  it('keeps the JSON root by default', async () => {
    const res = await client(make({ serviceName: 'plain-bit' }).getApp()).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: 'plain-bit up', status: 'ok', service: 'plain-bit' });
  });

  it('keeps the JSON root when the option is true', async () => {
    const res = await client(make({ serviceName: 'explicit-bit', registerRootRoute: true }).getApp()).get('/');
    expect(res.body).toMatchObject({ message: 'explicit-bit up' });
  });

  it('registers no root route when the option is false, so the Bit can serve its own', async () => {
    const bit = make({ serviceName: 'own-root-bit', registerRootRoute: false });
    expect((await client(bit.getApp()).get('/')).status).toBe(404);
    bit.getApp().get('/', (_req, res) => { res.status(200).send('own root'); });
    expect((await client(bit.getApp()).get('/')).text).toBe('own root');
  });

  it('does not affect the health routes', async () => {
    const bit = make({ serviceName: 'no-root-bit', registerRootRoute: false });
    for (const path of ['/healthz', '/readyz', '/livez']) {
      expect((await client(bit.getApp()).get(path)).status).toBe(200);
    }
  });
});
