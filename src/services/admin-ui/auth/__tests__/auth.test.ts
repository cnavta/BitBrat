/**
 * admin-ui authentication and permissions (Sprint 75, BL-013): AC-14, token sign-in and the session cookie,
 * dev auto-grant, and that no token, cookie or secret reaches the logs.
 */
import * as http from 'http';
import request from 'supertest';
import { parse as parseCookie } from 'cookie';
import { AdminUiServer } from '../../../../apps/admin-ui-service';
import { AuthService, hashApiToken } from '../../../../common/auth/api-token-auth';
import { verifyToken } from '../../../../common/security/signed-token';
import { apiErrorSchema, sessionSchema } from '../../../../types/tool-workbench';
import type { AdminModule } from '../../modules/module';
import { SESSION_COOKIE } from '../session';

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

const SESSION_SECRET = 'session-secret-fake-value';
const MCP_TOKEN = 'mcp-token-fake-value';
const ENV: Record<string, string> = {
  TOOL_ORCHESTRATOR_URL: 'http://tool-orchestrator:3000/mcp',
  LLM_BOT_URL: 'http://llm-bot:3000',
  DATABASE_URL: 'postgres://dbuser:dbpass-fake@db:5432/bitbrat',
  ADMIN_UI_ENVIRONMENT: 'staging',
  ADMIN_UI_PUBLIC_URL: 'http://staging.bitbrat.lan:3010',
  MCP_AUTH_TOKEN: MCP_TOKEN,
  ADMIN_UI_SESSION_SECRET: SESSION_SECRET,
  ADMIN_UI_STATIC_DIR: '/nonexistent-admin-ui-static',
};

// Tokens are secrets: every value below is fake.
const TOKEN_INSPECT = 'bb_pt_inspect_fake_token_value_0001';
const TOKEN_NONE = 'bb_pt_nopermission_fake_token_value_02';
const TOKEN_OTHER = 'bb_pt_other_fake_token_value_000003';

const toolsModule: AdminModule = {
  id: 'tools', title: 'Tool workbench', basePath: '/tools', permission: 'tool:inspect',
  registerRoutes: (router) => { router.get('/ping', (_req, res) => { res.json({ pong: true, uid: res.locals.principal.uid }); }); },
};

describe('admin-ui authentication', () => {
  const servers: AdminUiServer[] = [];
  let rows: Map<string, any>;
  let spies: jest.SpyInstance[] = [];
  let logged: string[];

  beforeEach(() => {
    rows = new Map<string, any>([
      [hashApiToken(TOKEN_INSPECT), { uid: 'owner-inspect', permissions: ['tool:inspect'] }],
      [hashApiToken(TOKEN_NONE), { uid: 'owner-none', permissions: ['event:inject'] }],
      [hashApiToken(TOKEN_OTHER), { uid: 'owner-other', permissions: ['tool:inspect'] }],
    ]);
    logged = [];
    process.env.LOG_LEVEL = 'debug';
    for (const fn of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spies.push(jest.spyOn(console, fn).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
    }
  });

  afterEach(async () => {
    while (servers.length) await servers.pop()!.close('test');
    closeLoopbackServers();
    spies.forEach((s) => s.mockRestore());
    spies = [];
    delete process.env.LOG_LEVEL;
  });

  const store = () => ({
    get: jest.fn(async (_t: string, id: string) => rows.get(id) ?? null),
    set: jest.fn(async (_t: string, id: string, doc: any) => { rows.set(id, doc); }),
  });
  const make = (env: Record<string, string> = {}, modules: AdminModule[] = [toolsModule]) => {
    // The real AuthService over a fake document store; no caching, so a deleted row is noticed at once.
    const verifier = new AuthService(store() as any, { info() {}, warn() {}, error() {}, debug() {} } as any, undefined, { cacheTtlMs: 0 });
    const s = new AdminUiServer({ env: { ...ENV, ...env }, modules, tokenVerifier: verifier });
    servers.push(s);
    return s.getApp();
  };
  const cookieOf = (res: request.Response): string => {
    const header = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(header).toBeDefined();
    return header as string;
  };
  const cookieValue = (setCookie: string): string => parseCookie(setCookie)[SESSION_COOKIE] as string;

  describe('AC-14: permission on every /api/v1/tools route', () => {
    it('401 unauthenticated without credentials', async () => {
      const res = await client(make()).get('/api/v1/tools/ping');
      expect(res.status).toBe(401);
      expect(apiErrorSchema.parse(res.body).error.code).toBe('unauthenticated');
    });

    it('401 for a bearer that is not a valid token, and for a malformed Authorization header', async () => {
      const app = make();
      expect((await client(app).get('/api/v1/tools/ping').set('Authorization', 'Bearer not-a-real-token')).status).toBe(401);
      expect((await client(app).get('/api/v1/tools/ping').set('Authorization', 'Basic abc')).status).toBe(401);
      expect((await client(app).get('/api/v1/tools/ping').set('Authorization', 'Bearer')).status).toBe(401);
    });

    it('403 forbidden, with details.uid, for a token without tool:inspect', async () => {
      const res = await client(make()).get('/api/v1/tools/ping').set('Authorization', `Bearer ${TOKEN_NONE}`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('forbidden');
      expect(res.body.error.details).toEqual({ uid: 'owner-none', permission: 'tool:inspect' });
    });

    it('reaches the route with tool:inspect', async () => {
      const res = await client(make()).get('/api/v1/tools/ping').set('Authorization', `Bearer ${TOKEN_INSPECT}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ pong: true, uid: 'owner-inspect' });
    });

    it('gates the whole module tree: an unknown tools route is 401 without credentials and 404 with them', async () => {
      const app = make();
      expect((await client(app).get('/api/v1/tools/does-not-exist')).status).toBe(401);
      const res = await client(app).get('/api/v1/tools/does-not-exist').set('Authorization', `Bearer ${TOKEN_INSPECT}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    });

    it('the session route stays open: it reports who the caller is, and never fails for lack of credentials', async () => {
      const app = make();
      expect((await client(app).get('/api/v1/session')).body.authenticated).toBe(false);
      const withToken = sessionSchema.parse((await client(app).get('/api/v1/session').set('Authorization', `Bearer ${TOKEN_INSPECT}`)).body);
      expect(withToken).toMatchObject({
        authenticated: true,
        principal: { uid: 'owner-inspect', method: 'api-token' },
        permissions: ['tool:inspect'],
        modules: [{ id: 'tools', permitted: true }],
      });
      const without = await client(app).get('/api/v1/session').set('Authorization', `Bearer ${TOKEN_NONE}`);
      expect(without.body).toMatchObject({ authenticated: true, modules: [{ id: 'tools', permitted: false }] });
    });

    it('a failing token store is "not authenticated", not an error page', async () => {
      const failing = { authenticate: async () => { throw new Error('db down'); }, authenticateHash: async () => { throw new Error('db down'); } };
      const s = new AdminUiServer({ env: ENV, modules: [toolsModule], tokenVerifier: failing });
      servers.push(s);
      const res = await client(s.getApp()).get('/api/v1/tools/ping').set('Authorization', `Bearer ${TOKEN_INSPECT}`);
      expect(res.status).toBe(401);
      expect(logged.join('\n')).toContain('admin_ui.auth.store_unavailable');
    });
  });

  describe('POST /auth/token and the session cookie', () => {
    const signIn = (app: ReturnType<typeof make>, token = TOKEN_INSPECT) =>
      client(app).post('/auth/token').set('Content-Type', 'application/json').send({ token });

    it('sets bb_admin_session: HttpOnly, SameSite=Lax, Path=/, holding the token row ID and never the token', async () => {
      const res = await signIn(make());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ authenticated: true, uid: 'owner-inspect' });
      expect(res.headers['cache-control']).toBe('no-store');
      const setCookie = cookieOf(res);
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).toMatch(/Path=\//);
      expect(setCookie).toMatch(/Max-Age=43200/); // 12 hours by default
      expect(setCookie).not.toMatch(/Secure/i); // plain HTTP request
      const payload = verifyToken<any>(cookieValue(setCookie), SESSION_SECRET);
      expect(payload).toMatchObject({ uid: 'owner-inspect', method: 'api-token', tokenId: hashApiToken(TOKEN_INSPECT) });
      expect(JSON.stringify(payload)).not.toContain(TOKEN_INSPECT);
      expect(setCookie).not.toContain(TOKEN_INSPECT);
    });

    it('is Secure when the request arrived over HTTPS (x-forwarded-proto)', async () => {
      const res = await client(make()).post('/auth/token').set('Content-Type', 'application/json').set('X-Forwarded-Proto', 'https').send({ token: TOKEN_INSPECT });
      expect(cookieOf(res)).toMatch(/Secure/i);
    });

    it('a request with the cookie is authenticated and reaches the route', async () => {
      const app = make();
      const cookie = `${SESSION_COOKIE}=${cookieValue(cookieOf(await signIn(app)))}`;
      const session = await client(app).get('/api/v1/session').set('Cookie', cookie);
      expect(session.body).toMatchObject({ authenticated: true, principal: { uid: 'owner-inspect', method: 'api-token' } });
      const res = await client(app).get('/api/v1/tools/ping').set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.body.uid).toBe('owner-inspect');
    });

    it('deleting the token row ends the session', async () => {
      const app = make();
      const cookie = `${SESSION_COOKIE}=${cookieValue(cookieOf(await signIn(app)))}`;
      expect((await client(app).get('/api/v1/tools/ping').set('Cookie', cookie)).status).toBe(200);
      rows.delete(hashApiToken(TOKEN_INSPECT));
      expect((await client(app).get('/api/v1/tools/ping').set('Cookie', cookie)).status).toBe(401);
      expect((await client(app).get('/api/v1/session').set('Cookie', cookie)).body.authenticated).toBe(false);
    });

    it('a revoked permission is seen on the next request (permissions are read from the row each time)', async () => {
      const app = make();
      const cookie = `${SESSION_COOKIE}=${cookieValue(cookieOf(await signIn(app)))}`;
      rows.set(hashApiToken(TOKEN_INSPECT), { uid: 'owner-inspect', permissions: [] });
      expect((await client(app).get('/api/v1/tools/ping').set('Cookie', cookie)).status).toBe(403);
    });

    it('rejects an unknown token with 401 and sets no cookie', async () => {
      const res = await signIn(make(), 'bb_pt_not_a_token_at_all_00000000');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('unauthenticated');
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('rejects a non-JSON content type', async () => {
      const app = make();
      const form = await client(app).post('/auth/token').type('form').send({ token: TOKEN_INSPECT });
      expect(form.status).toBe(400);
      expect(form.body.error.code).toBe('invalid_request');
      expect(form.headers['set-cookie']).toBeUndefined();
      const text = await client(app).post('/auth/token').set('Content-Type', 'text/plain').send(TOKEN_INSPECT);
      expect(text.status).toBe(400);
      expect(text.headers['set-cookie']).toBeUndefined();
    });

    it.each([{}, { token: '' }, { token: 7 }, { token: 'x'.repeat(513) }])('rejects the body %j', async (body) => {
      const res = await client(make()).post('/auth/token').set('Content-Type', 'application/json').send(body);
      expect(res.status).toBe(400);
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('rejects a forged, tampered or expired cookie', async () => {
      const app = make();
      const good = cookieValue(cookieOf(await signIn(app)));
      const tampered = `${good.slice(0, -2)}${good.endsWith('AA') ? 'BB' : 'AA'}`;
      expect((await client(app).get('/api/v1/tools/ping').set('Cookie', `${SESSION_COOKIE}=${tampered}`)).status).toBe(401);
      expect((await client(app).get('/api/v1/tools/ping').set('Cookie', `${SESSION_COOKIE}=garbage`)).status).toBe(401);
      const { issueToken } = await import('../../../../common/security/signed-token');
      const wrongKey = issueToken({ uid: 'owner-inspect', method: 'api-token', tokenId: hashApiToken(TOKEN_INSPECT) }, 'some-other-secret', 600);
      expect((await client(app).get('/api/v1/tools/ping').set('Cookie', `${SESSION_COOKIE}=${wrongKey}`)).status).toBe(401);
      const expired = issueToken({ uid: 'owner-inspect', method: 'api-token', tokenId: hashApiToken(TOKEN_INSPECT) }, SESSION_SECRET, 60, Math.floor(Date.now() / 1000) - 3600);
      expect((await client(app).get('/api/v1/tools/ping').set('Cookie', `${SESSION_COOKIE}=${expired}`)).status).toBe(401);
    });

    it('a cookie for one token does not carry another token\'s permissions', async () => {
      const app = make();
      const cookie = `${SESSION_COOKIE}=${cookieValue(cookieOf(await signIn(app, TOKEN_OTHER)))}`;
      const res = await client(app).get('/api/v1/tools/ping').set('Cookie', cookie);
      expect(res.body.uid).toBe('owner-other');
    });

    it('POST /auth/logout clears the cookie', async () => {
      const res = await client(make()).post('/auth/logout').set('Content-Type', 'application/json').send({});
      expect(res.status).toBe(200);
      const setCookie = cookieOf(res);
      expect(parseCookie(setCookie)[SESSION_COOKIE]).toBe('');
      expect(setCookie).toMatch(/Max-Age=0/);
      expect(setCookie).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect(setCookie).toMatch(/HttpOnly/i);
    });

    it('POST /auth/logout needs JSON too, and GET /auth/token is not a route', async () => {
      const app = make();
      expect((await client(app).post('/auth/logout').type('form').send({ a: 1 })).status).toBe(400);
      const get = await client(app).get('/auth/token');
      expect(get.status).toBe(404);
      expect(get.body.error.code).toBe('not_found');
    });
  });

  describe('dev auto-grant', () => {
    it('is off by default: a request with no credentials is not authenticated', async () => {
      const app = make();
      expect((await client(app).get('/api/v1/session')).body.authenticated).toBe(false);
      expect((await client(app).get('/api/v1/tools/ping')).status).toBe(401);
      expect(logged.join('\n')).not.toContain('admin_ui.dev_auto_grant_enabled');
    });

    it('with ADMIN_UI_DEV_AUTO_GRANT=true a request with no credentials is dev:local with every module permission', async () => {
      const app = make({ ADMIN_UI_DEV_AUTO_GRANT: 'true' });
      const session = sessionSchema.parse((await client(app).get('/api/v1/session')).body);
      expect(session).toMatchObject({ authenticated: true, principal: { uid: 'dev:local', method: 'dev' }, permissions: ['tool:inspect'], modules: [{ id: 'tools', permitted: true }] });
      const res = await client(app).get('/api/v1/tools/ping');
      expect(res.status).toBe(200);
      expect(res.body.uid).toBe('dev:local');
    });

    it('logs admin_ui.dev_auto_grant_enabled at warn on startup', () => {
      const warn = jest.spyOn(console, 'warn');
      make({ ADMIN_UI_DEV_AUTO_GRANT: 'true' });
      const line = warn.mock.calls.map((c) => String(c[0])).find((l) => l.includes('admin_ui.dev_auto_grant_enabled'));
      expect(line).toBeDefined();
      expect(JSON.parse(line as string)).toMatchObject({ level: 'warn', msg: 'admin_ui.dev_auto_grant_enabled' });
    });

    it('only the exact value "true" turns it on', async () => {
      for (const v of ['1', 'yes', 'false', '']) {
        expect((await client(make({ ADMIN_UI_DEV_AUTO_GRANT: v })).get('/api/v1/tools/ping')).status).toBe(401);
      }
    });

    it('does not replace credentials that are present but not valid', async () => {
      const app = make({ ADMIN_UI_DEV_AUTO_GRANT: 'true' });
      expect((await client(app).get('/api/v1/tools/ping').set('Authorization', 'Bearer not-a-real-token')).status).toBe(401);
      expect((await client(app).get('/api/v1/tools/ping').set('Authorization', `Bearer ${TOKEN_NONE}`)).status).toBe(403);
    });

    it('a stale or forged session cookie counts as no cookie in dev mode', async () => {
      const res = await client(make({ ADMIN_UI_DEV_AUTO_GRANT: 'true' })).get('/api/v1/tools/ping').set('Cookie', `${SESSION_COOKIE}=garbage`);
      expect(res.body.uid).toBe('dev:local');
    });
  });

  describe('logs', () => {
    it('hold no token, cookie value, session secret or token hash after a sign-in, a denied request and a granted request', async () => {
      const app = make();
      const signIn = await client(app).post('/auth/token').set('Content-Type', 'application/json').send({ token: TOKEN_INSPECT });
      const cookie = cookieValue(cookieOf(signIn));
      await client(app).post('/auth/token').set('Content-Type', 'application/json').send({ token: 'bb_pt_wrong_fake_token_value_000004' });
      await client(app).get('/api/v1/tools/ping');
      await client(app).get('/api/v1/tools/ping').set('Authorization', `Bearer ${TOKEN_NONE}`);
      await client(app).get('/api/v1/tools/ping').set('Cookie', `${SESSION_COOKIE}=${cookie}`);
      await client(app).get('/api/v1/tools/ping').set('Authorization', `Bearer ${TOKEN_INSPECT}`);

      const output = logged.join('\n');
      expect(output).toContain('admin_ui.auth.login');
      expect(output).toContain('admin_ui.auth.denied');
      for (const secret of [
        TOKEN_INSPECT, TOKEN_NONE, TOKEN_OTHER, 'bb_pt_wrong_fake_token_value_000004', cookie, SESSION_SECRET, MCP_TOKEN,
        hashApiToken(TOKEN_INSPECT), hashApiToken(TOKEN_NONE), 'dbpass-fake',
      ]) {
        expect(output).not.toContain(secret);
      }
    });
  });
});
