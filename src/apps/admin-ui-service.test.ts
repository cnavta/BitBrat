/**
 * admin-ui Bit skeleton (Sprint 75, BL-012): settings, module system, session route, error envelope, static serving.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import request from 'supertest';
import { loopbackClient as client, closeLoopbackServers } from '../common/__tests__/support/loopback-client';
import { sessionSchema, apiErrorSchema } from '../types/tool-workbench';
import { AdminUiServer } from './admin-ui-service';
import { AdminUiConfigError } from '../services/admin-ui/config';
import type { AdminModule } from '../services/admin-ui/modules/module';

const ENV: Record<string, string> = {
  TOOL_ORCHESTRATOR_URL: 'http://tool-orchestrator:3000/mcp',
  LLM_BOT_URL: 'http://llm-bot:3000',
  DATABASE_URL: 'postgres://dbuser:dbpass-fake@db:5432/bitbrat',
  ADMIN_UI_ENVIRONMENT: 'staging',
  ADMIN_UI_PUBLIC_URL: 'http://staging.bitbrat.lan:3010',
  MCP_AUTH_TOKEN: 'mcp-token-fake-value',
  ADMIN_UI_SESSION_SECRET: 'session-secret-fake-value',
};

describe('admin-ui', () => {
  const servers: AdminUiServer[] = [];
  const dirs: string[] = [];

  const fixtureDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-ui-static-'));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><div id="root">fixture app</div></body></html>');
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'console.log("app");');
    fs.writeFileSync(path.join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    return dir;
  };
  /** The same fixture below a dot-named directory, as in a checkout under `.worktrees/` (see static.ts). */
  const fixtureDirUnderDotDirectory = (): string => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), '.admin-ui-hidden-'));
    dirs.push(parent);
    const dir = path.join(parent, 'dist');
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><div id="root">fixture app</div></body></html>');
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'console.log("app");');
    return dir;
  };
  const emptyDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-ui-nostatic-'));
    dirs.push(dir);
    return path.join(dir, 'does-not-exist');
  };
  const make = (env: Record<string, string | undefined> = {}, modules?: AdminModule[]) => {
    const s = new AdminUiServer({ env: { ...ENV, ADMIN_UI_STATIC_DIR: emptyDir(), ...env }, modules });
    servers.push(s);
    return s;
  };

  afterEach(async () => {
    while (servers.length) await servers.pop()!.close('test');
    await closeLoopbackServers();
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  describe('settings', () => {
    it.each(['TOOL_ORCHESTRATOR_URL', 'LLM_BOT_URL', 'DATABASE_URL', 'ADMIN_UI_ENVIRONMENT', 'ADMIN_UI_PUBLIC_URL', 'MCP_AUTH_TOKEN', 'ADMIN_UI_SESSION_SECRET'])(
      'a missing %s stops startup with the key named',
      (key) => {
        expect(() => new AdminUiServer({ env: { ...ENV, [key]: undefined } })).toThrow(AdminUiConfigError);
        expect(() => new AdminUiServer({ env: { ...ENV, [key]: undefined } })).toThrow(new RegExp(key));
      },
    );

    it('exposes the validated settings', () => {
      expect(make().settings).toMatchObject({ environment: 'staging', publicUrl: 'http://staging.bitbrat.lan:3010' });
    });
  });

  describe('session route', () => {
    it('answers 200 with authenticated: false, the environment, login methods and the module list', async () => {
      const res = await (await client(make().getApp())).get('/api/v1/session');
      expect(res.status).toBe(200);
      const session = sessionSchema.parse(res.body);
      expect(session).toEqual({
        authenticated: false,
        permissions: [],
        environment: 'staging',
        loginMethods: ['token'],
        modules: [{ id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: false }],
      });
    });

    it('offers the OAuth providers only when sign-in is configured (secret and oauth-flow URL both set)', async () => {
      const on = make({ OPERATOR_LOGIN_SECRET: 'login-secret-fake', OAUTH_FLOW_PUBLIC_URL: 'http://staging.bitbrat.lan:3001', ADMIN_UI_LOGIN_PROVIDERS: 'twitch' });
      expect((await (await client(on.getApp())).get('/api/v1/session')).body.loginMethods).toEqual(['twitch', 'token']);
      const half = make({ OPERATOR_LOGIN_SECRET: 'login-secret-fake' });
      expect((await (await client(half.getApp())).get('/api/v1/session')).body.loginMethods).toEqual(['token']);
    });

    it('lists every module registered through the AdminModule interface', async () => {
      const routes = jest.fn();
      const extra: AdminModule = { id: 'models', title: 'Models', basePath: '/models', permission: 'model:read', registerRoutes: routes };
      const server = make({}, [extra]);
      const body = (await (await client(server.getApp())).get('/api/v1/session')).body;
      expect(body.modules).toEqual([{ id: 'models', title: 'Models', basePath: '/models', permitted: false }]);
      expect(routes).toHaveBeenCalledTimes(1);
    });

    it('mounts a module\'s routes under /api/v1/<id>', async () => {
      const mod: AdminModule = {
        id: 'demo', title: 'Demo', basePath: '/demo', permission: 'demo:read',
        registerRoutes: (router) => { router.get('/ping', (_req, res) => { res.json({ pong: true }); }); },
      };
      // Module routes need the module's permission (BL-013); the dev auto-grant stands in for a signed-in caller here.
      const res = await (await client(make({ ADMIN_UI_DEV_AUTO_GRANT: 'true' }, [mod]).getApp())).get('/api/v1/demo/ping');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ pong: true });
      expect(res.headers['cache-control']).toBe('no-store');
    });
  });

  describe('API envelope and headers', () => {
    it.each(['/api/unknown', '/api/v1/unknown', '/api/v2/session', '/api'])('an unknown path (%s) is 404 with the error envelope', async (url) => {
      const res = await (await client(make().getApp())).get(url);
      expect(res.status).toBe(404);
      expect(apiErrorSchema.parse(res.body).error.code).toBe('not_found');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('an unknown route inside a module is 404 for a caller who has the permission', async () => {
      const res = await (await client(make({ ADMIN_UI_DEV_AUTO_GRANT: 'true' }).getApp())).get('/api/v1/tools/unknown');
      expect(res.status).toBe(404);
      expect(apiErrorSchema.parse(res.body).error.code).toBe('not_found');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('a non-GET to an unknown API path is 404 with the envelope too', async () => {
      const res = await (await client(make().getApp())).post('/api/v1/session').send({});
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    });

    it('every /api response carries Cache-Control: no-store', async () => {
      const app = make().getApp();
      for (const url of ['/api/v1/session', '/api/v1/nope', '/api/nope']) {
        expect((await (await client(app)).get(url)).headers['cache-control']).toBe('no-store');
      }
    });

    it('a failing module route answers the generic envelope: no message, stack or secret', async () => {
      const mod: AdminModule = {
        id: 'boom', title: 'Boom', basePath: '/boom', permission: 'boom:read',
        registerRoutes: (router) => { router.get('/x', () => { throw new Error(`failed with ${ENV.MCP_AUTH_TOKEN}`); }); },
      };
      const res = await (await client(make({ ADMIN_UI_DEV_AUTO_GRANT: 'true' }, [mod]).getApp())).get('/api/v1/boom/x');
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: { code: 'internal_error', message: 'Unexpected error' } });
      expect(JSON.stringify(res.body)).not.toContain(ENV.MCP_AUTH_TOKEN);
    });

    it('a malformed JSON body is invalid_request, not a crash', async () => {
      const res = await (await client(make().getApp())).post('/api/v1/session').set('Content-Type', 'application/json').send('{bad');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
    });
  });

  describe('static serving', () => {
    it('without a build directory the Bit starts, GET / returns the "not built" page and the API still works', async () => {
      const app = make().getApp();
      const root = await (await client(app)).get('/');
      expect(root.status).toBe(200);
      expect(root.headers['content-type']).toMatch(/html/);
      expect(root.text).toContain('web application is not built');
      expect((await (await client(app)).get('/tools/compare')).text).toContain('web application is not built');
      expect((await (await client(app)).get('/api/v1/session')).status).toBe(200);
    });

    it('with a build directory GET / returns index.html with the TA 6.6 headers', async () => {
      const res = await (await client(make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp())).get('/');
      expect(res.status).toBe(200);
      expect(res.text).toContain('fixture app');
      expect(res.headers['content-security-policy']).toBe("default-src 'self'; frame-ancestors 'none'");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('same-origin');
      expect(res.headers['cache-control']).toBe('no-cache');
    });

    it('serves the application when the build directory path contains a dot-directory (a checkout under .worktrees/)', async () => {
      const dir = fixtureDirUnderDotDirectory();
      expect(dir).toContain(`${path.sep}.admin-ui-hidden-`);
      const app = make({ ADMIN_UI_STATIC_DIR: dir }).getApp();
      for (const url of ['/', '/tools/compare?a=root', '/login']) {
        const res = await (await client(app)).get(url).set('Accept', 'text/html');
        expect([url, res.status]).toEqual([url, 200]);
        expect(res.text).toContain('fixture app');
      }
      expect((await (await client(app)).get('/assets/app-abc123.js')).status).toBe(200);
    });

    it('GET /tools/compare (a client-side route) falls back to index.html', async () => {
      const app = make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp();
      for (const url of ['/tools/compare', '/tools/compare?a=root&b=ns:utility', '/login']) {
        const res = await (await client(app)).get(url).set('Accept', 'text/html');
        expect(res.status).toBe(200);
        expect(res.text).toContain('fixture app');
        expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      }
    });

    it('hashed assets are immutable and index.html is not cached', async () => {
      const app = make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp();
      const asset = await (await client(app)).get('/assets/app-abc123.js');
      expect(asset.status).toBe(200);
      expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect((await (await client(app)).get('/index.html')).headers['cache-control']).toBe('no-cache');
      expect((await (await client(app)).get('/favicon.svg')).status).toBe(200);
    });

    it('a missing file (a path with an extension) is 404, not the application', async () => {
      const app = make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp();
      for (const url of ['/assets/missing.js', '/nope.css']) {
        const res = await (await client(app)).get(url);
        expect(res.status).toBe(404);
        expect(res.text).not.toContain('fixture app');
      }
    });

    it('does not serve files outside the directory', async () => {
      const dir = fixtureDir();
      fs.writeFileSync(path.join(path.dirname(dir), 'admin-ui-secret.txt'), 'outside');
      const res = await (await client(make({ ADMIN_UI_STATIC_DIR: dir }).getApp())).get('/..%2Fadmin-ui-secret.txt');
      expect(res.text).not.toContain('outside');
      fs.rmSync(path.join(path.dirname(dir), 'admin-ui-secret.txt'), { force: true });
    });

    it('the fallback never answers reserved prefixes, even for a browser', async () => {
      const app = make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp();
      for (const url of ['/api/anything', '/auth/login/twitch', '/_debug/nothing']) {
        const res = await (await client(app)).get(url).set('Accept', 'text/html');
        expect(res.text).not.toContain('fixture app');
        expect(res.status).toBe(404);
      }
      expect((await (await client(app)).get('/mcp').set('Accept', 'text/html')).text).not.toContain('fixture app');
    });

    it('a non-GET to a client-side path is not the application', async () => {
      const res = await (await client(make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp())).post('/tools/compare').send({});
      expect(res.status).toBe(404);
    });
  });

  describe('as a Bit', () => {
    it('/healthz, /readyz and /livez answer as for any Bit', async () => {
      const app = make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp();
      for (const url of ['/healthz', '/readyz', '/livez']) {
        const res = await (await client(app)).get(url).set('Accept', 'text/html');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ status: 'ok', service: 'admin-ui' });
      }
    });

    it('/mcp is the base control plane: it is mounted and is not the web application', async () => {
      const res = await (await client(make({ ADMIN_UI_STATIC_DIR: fixtureDir() }).getApp()))
        .post('/mcp')
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
      expect(res.text).not.toContain('fixture app');
      expect(res.status).not.toBe(404);
    });
  });
});
