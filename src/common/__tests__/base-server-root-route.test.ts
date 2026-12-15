/**
 * Sprint 75 (BL-012, D-20): `registerRootRoute`. The base constructor registers `GET /` before `setup` runs, so a
 * Bit that serves its own `/` must switch the base route off. Default true: every other Bit is unchanged.
 */
import * as http from 'http';
import request from 'supertest';
import { loopbackClient as client, closeLoopbackServers } from './support/loopback-client';
import { Bit } from '../base-server';

describe('Bit registerRootRoute option (BL-012)', () => {
  const servers: Bit[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close('test');
    await closeLoopbackServers();
  });
  const make = (opts: ConstructorParameters<typeof Bit>[0]) => {
    const b = new Bit(opts);
    servers.push(b);
    return b;
  };

  it('keeps the JSON root by default', async () => {
    const res = await (await client(make({ serviceName: 'plain-bit' }).getApp())).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: 'plain-bit up', status: 'ok', service: 'plain-bit' });
  });

  it('keeps the JSON root when the option is true', async () => {
    const res = await (await client(make({ serviceName: 'explicit-bit', registerRootRoute: true }).getApp())).get('/');
    expect(res.body).toMatchObject({ message: 'explicit-bit up' });
  });

  it('registers no root route when the option is false, so the Bit can serve its own', async () => {
    const bit = make({ serviceName: 'own-root-bit', registerRootRoute: false });
    expect((await (await client(bit.getApp())).get('/')).status).toBe(404);
    bit.getApp().get('/', (_req, res) => { res.status(200).send('own root'); });
    expect((await (await client(bit.getApp())).get('/')).text).toBe('own root');
  });

  it('does not affect the health routes', async () => {
    const bit = make({ serviceName: 'no-root-bit', registerRootRoute: false });
    for (const path of ['/healthz', '/readyz', '/livez']) {
      expect((await (await client(bit.getApp())).get(path)).status).toBe(200);
    }
  });
});
