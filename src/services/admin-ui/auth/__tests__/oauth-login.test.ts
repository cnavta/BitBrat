/**
 * admin-ui OAuth sign-in (Sprint 75, BL-031): the two routes of the browser's redirect chain, the session they set,
 * and the permissions a signed-in human gets. oauth-flow is not involved: its assertions are signed in the test with
 * the shared secret, exactly as oauth-flow signs them (src/services/oauth/login-routes.ts has its own tests).
 */
import { parse as parseCookie } from 'cookie';
import { AdminUiServer } from '../../../../apps/admin-ui-service';
import { closeLoopbackServers, loopbackClient as client } from '../../../../common/__tests__/support/loopback-client';
import {
  LOGIN_ASSERTION_PURPOSE,
  LOGIN_REQUEST_PURPOSE,
  LOGIN_STATE_PURPOSE,
  nonceHashOf,
  type LoginRequestPayload,
} from '../../../../common/security/operator-login';
import { issueToken, verifyToken } from '../../../../common/security/signed-token';
import { apiErrorSchema, sessionSchema } from '../../../../types/tool-workbench';
import type { AdminModule } from '../../modules/module';
import { LOGIN_NONCE_COOKIE } from '../login-nonce';
import { loginReturnTo } from '../oauth-login';
import { SESSION_COOKIE } from '../session';

const SESSION_SECRET = 'session-secret-fake-value';
const LOGIN_SECRET = 'operator-login-secret-fake-value';
const MCP_TOKEN = 'mcp-token-fake-value';
const OAUTH_FLOW = 'http://oauth-flow.example.test:3001';
const OPERATOR = 'twitch:91960688';
const ENV: Record<string, string> = {
  TOOL_ORCHESTRATOR_URL: 'http://tool-orchestrator:3000/mcp',
  LLM_BOT_URL: 'http://llm-bot:3000',
  DATABASE_URL: 'postgres://dbuser:dbpass-fake@db:5432/bitbrat',
  ADMIN_UI_ENVIRONMENT: 'staging',
  ADMIN_UI_PUBLIC_URL: 'http://staging.example.test:3020',
  MCP_AUTH_TOKEN: MCP_TOKEN,
  ADMIN_UI_SESSION_SECRET: SESSION_SECRET,
  ADMIN_UI_STATIC_DIR: '/nonexistent-admin-ui-static',
  OPERATOR_LOGIN_SECRET: LOGIN_SECRET,
  OAUTH_FLOW_PUBLIC_URL: OAUTH_FLOW,
  ADMIN_UI_OPERATORS: OPERATOR,
};

const toolsModule: AdminModule = {
  id: 'tools', title: 'Tool workbench', basePath: '/tools', permission: 'tool:inspect',
  registerRoutes: (router) => { router.get('/ping', (_req, res) => { res.json({ pong: true, uid: res.locals.principal.uid }); }); },
};

type Row = { roles: string[]; status?: string };

describe('admin-ui OAuth sign-in', () => {
  const servers: AdminUiServer[] = [];
  let rows: Map<string, Row>;
  let lookups: string[];
  let logged: string[];
  /** Where the log stood when the last callback request was sent: `rejected` looks only at what that request logged. */
  let mark = 0;
  let spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    rows = new Map();
    lookups = [];
    logged = [];
    mark = 0;
    process.env.LOG_LEVEL = 'debug';
    for (const fn of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spies.push(jest.spyOn(console, fn).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
    }
  });
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close('test');
    await closeLoopbackServers();
    spies.forEach((s) => s.mockRestore());
    spies = [];
    delete process.env.LOG_LEVEL;
  });

  const make = (env: Record<string, string | undefined> = {}) => {
    const merged: Record<string, string | undefined> = { ...ENV, ...env };
    const s = new AdminUiServer({
      env: merged,
      modules: [toolsModule],
      tokenVerifier: { authenticate: async () => null, authenticateHash: async () => null },
      users: { getById: async (id: string) => { lookups.push(id); return rows.get(id) ?? null; } },
    });
    servers.push(s);
    return s.getApp();
  };

  const setCookies = (res: { headers: Record<string, unknown> }): string[] => ([] as string[]).concat((res.headers['set-cookie'] as string[] | string | undefined) ?? []);
  const cookieNamed = (res: { headers: Record<string, unknown> }, name: string): string | undefined => setCookies(res).find((c) => c.startsWith(`${name}=`));
  const valueOf = (setCookie: string | undefined, name: string): string => parseCookie(setCookie ?? '')[name] as string;

  /** `GET /auth/login/:provider`, as the browser does it. */
  async function begin(app: ReturnType<typeof make>, provider = 'twitch', returnTo?: string) {
    const res = await (await client(app)).get(`/auth/login/${provider}`).query(returnTo === undefined ? {} : { return_to: returnTo });
    const nonce = valueOf(cookieNamed(res, LOGIN_NONCE_COOKIE), LOGIN_NONCE_COOKIE);
    const location = res.headers.location ? new URL(String(res.headers.location)) : undefined;
    const request = location?.searchParams.get('request') ?? undefined;
    return { res, nonce, location, request };
  }

  /** An assertion signed the way oauth-flow signs one. */
  const assertion = (nonce: string, over: Record<string, unknown> = {}, ttl = 60, now?: number): string =>
    issueToken(
      {
        purpose: LOGIN_ASSERTION_PURPOSE, sub: OPERATOR, provider: 'twitch', username: 'castiron', client: 'admin-ui',
        nonceHash: nonceHashOf(nonce), returnTo: '/tools/compare?a=root', jti: `jti-${Math.random().toString(36).slice(2)}`, ...over,
      },
      LOGIN_SECRET, ttl, now,
    );

  const finish = async (app: ReturnType<typeof make>, token: string | undefined, nonce?: string) => {
    mark = logged.length;
    let req = (await client(app)).get('/auth/callback').query(token === undefined ? {} : { assertion: token });
    if (nonce !== undefined) req = req.set('Cookie', `${LOGIN_NONCE_COOKIE}=${nonce}`);
    return req;
  };

  describe('GET /auth/login/:provider', () => {
    it('redirects to oauth-flow with a signed request and sets the nonce cookie', async () => {
      const { res, nonce, location, request } = await begin(make(), 'twitch', '/tools/compare?a=root');
      expect(res.status).toBe(302);
      expect(`${location!.origin}${location!.pathname}`).toBe(`${OAUTH_FLOW}/oauth/login/twitch/start`);
      expect([...location!.searchParams.keys()]).toEqual(['request']);
      expect(res.headers['cache-control']).toBe('no-store');

      const payload = verifyToken<LoginRequestPayload>(request!, LOGIN_SECRET)!;
      expect(payload).toMatchObject({
        purpose: LOGIN_REQUEST_PURPOSE, client: 'admin-ui', nonceHash: nonceHashOf(nonce), returnTo: '/tools/compare?a=root',
      });
      expect(payload.exp - payload.iat).toBe(600);
      // Only the hash leaves admin-ui, never the nonce.
      expect(String(res.headers.location)).not.toContain(nonce);
    });

    it('the nonce cookie is HttpOnly, SameSite=Lax, limited to /auth, ten minutes, and Secure only over HTTPS', async () => {
      const app = make();
      const http = cookieNamed((await begin(app)).res, LOGIN_NONCE_COOKIE)!;
      expect(http).toMatch(/HttpOnly/i);
      expect(http).toMatch(/SameSite=Lax/i);
      expect(http).toMatch(/Path=\/auth(;|$)/);
      expect(http).toMatch(/Max-Age=600/);
      expect(http).not.toMatch(/Secure/i);
      const https = cookieNamed(await (await client(app)).get('/auth/login/twitch').set('x-forwarded-proto', 'https'), LOGIN_NONCE_COOKIE)!;
      expect(https).toMatch(/Secure/i);
    });

    it('uses a new nonce, and a new request, every time', async () => {
      const app = make();
      const a = await begin(app);
      const b = await begin(app);
      expect(a.nonce).not.toBe(b.nonce);
      expect(a.nonce.length).toBeGreaterThanOrEqual(40);
      expect(a.request).not.toBe(b.request);
    });

    it('works for Discord and for any spelling of the provider name', async () => {
      const app = make();
      expect((await begin(app, 'discord')).location!.pathname).toBe('/oauth/login/discord/start');
      expect((await begin(app, 'TWITCH')).location!.pathname).toBe('/oauth/login/twitch/start');
    });

    it('builds the oauth-flow address from a base with a path prefix or a trailing slash', async () => {
      expect((await begin(make({ OAUTH_FLOW_PUBLIC_URL: `${OAUTH_FLOW}/gateway/` }))).location!.pathname).toBe('/gateway/oauth/login/twitch/start');
    });

    it.each([
      ['a path with a query', '/tools/compare?a=root&b=ns:utility', '/tools/compare?a=root&b=ns:utility'],
      ['the root', '/', '/'],
      ['nothing', undefined, '/'],
      ['an absolute URL', 'https://evil.example/', '/'],
      ['a protocol-relative URL', '//evil.example', '/'],
      ['a backslash path', '/\\evil.example', '/'],
      ['the login page itself', '/login?return_to=/x', '/'],
      ['a path inside the login page', '/login/anything', '/'],
      ['an auth route', '/auth/logout', '/'],
      ['the callback', '/auth/callback?assertion=x', '/'],
      ['an api route', '/api/v1/session', '/'],
      ['a control character', '/tools\n/x', '/'],
    ])('return_to: %s gives %s', async (_n, input, expected) => {
      const { request } = await begin(make(), 'twitch', input);
      expect(verifyToken<LoginRequestPayload>(request!, LOGIN_SECRET)!.returnTo).toBe(expected);
    });

    it('return_to given twice (an array) is ignored', async () => {
      const res = await (await client(make())).get('/auth/login/twitch?return_to=/a&return_to=/b');
      expect(verifyToken<LoginRequestPayload>(new URL(String(res.headers.location)).searchParams.get('request')!, LOGIN_SECRET)!.returnTo).toBe('/');
    });

    it.each([
      ['a provider that is not known', {}, 'github'],
      ['a provider left out of ADMIN_UI_LOGIN_PROVIDERS', { ADMIN_UI_LOGIN_PROVIDERS: 'twitch' }, 'discord'],
      ['no OPERATOR_LOGIN_SECRET', { OPERATOR_LOGIN_SECRET: undefined }, 'twitch'],
      ['no OAUTH_FLOW_PUBLIC_URL', { OAUTH_FLOW_PUBLIC_URL: undefined }, 'twitch'],
      ['a blank OAUTH_FLOW_PUBLIC_URL', { OAUTH_FLOW_PUBLIC_URL: '  ' }, 'twitch'],
    ])('answers 404 for %s, and sets no cookie', async (_n, env, provider) => {
      const res = await (await client(make(env))).get(`/auth/login/${provider}`);
      expect(res.status).toBe(404);
      expect(apiErrorSchema.parse(res.body).error.code).toBe('not_found');
      expect(setCookies(res)).toEqual([]);
    });
  });

  describe('GET /auth/callback', () => {
    it('accepts a valid assertion from the browser that started the sign-in: session cookie, nonce cookie removed, redirect to returnTo', async () => {
      const app = make();
      const { nonce } = await begin(app);
      const res = await finish(app, assertion(nonce), nonce);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('/tools/compare?a=root');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['referrer-policy']).toBe('no-referrer');

      const session = cookieNamed(res, SESSION_COOKIE)!;
      expect(session).toMatch(/HttpOnly/i);
      expect(session).toMatch(/SameSite=Lax/i);
      expect(session).toMatch(/Path=\//);
      expect(session).toMatch(/Max-Age=43200/);
      expect(verifyToken<any>(valueOf(session, SESSION_COOKIE), SESSION_SECRET)).toMatchObject({ uid: OPERATOR, displayName: 'castiron', method: 'oauth:twitch' });
      const cleared = cookieNamed(res, LOGIN_NONCE_COOKIE)!;
      expect(cleared).toMatch(/Max-Age=0/);
      expect(valueOf(cleared, LOGIN_NONCE_COOKIE)).toBe('');
    });

    it('the session it sets is a signed-in session: the person and their permissions are read from it', async () => {
      const app = make();
      const { nonce } = await begin(app);
      const cookie = valueOf(cookieNamed(await finish(app, assertion(nonce), nonce), SESSION_COOKIE), SESSION_COOKIE);

      const session = sessionSchema.parse((await (await client(app)).get('/api/v1/session').set('Cookie', `${SESSION_COOKIE}=${cookie}`)).body);
      expect(session).toMatchObject({
        authenticated: true,
        principal: { uid: OPERATOR, displayName: 'castiron', method: 'oauth:twitch' },
        permissions: ['tool:inspect'],
        modules: [{ id: 'tools', permitted: true }],
      });
      const ping = await (await client(app)).get('/api/v1/tools/ping').set('Cookie', `${SESSION_COOKIE}=${cookie}`);
      expect(ping.status).toBe(200);
      expect(ping.body).toEqual({ pong: true, uid: OPERATOR });
    });

    it('a Discord sign-in gives a discord session', async () => {
      const app = make({ ADMIN_UI_OPERATORS: 'discord:777' });
      const { nonce } = await begin(app, 'discord');
      const res = await finish(app, assertion(nonce, { sub: 'discord:777', provider: 'discord', username: 'dnick' }), nonce);
      expect(verifyToken<any>(valueOf(cookieNamed(res, SESSION_COOKIE), SESSION_COOKIE), SESSION_SECRET)).toMatchObject({ uid: 'discord:777', method: 'oauth:discord' });
    });

    it('a Discord sign-in is a signed-in session too, with its permissions resolved like Twitch ones', async () => {
      rows.set('discord:777', { roles: ['admin'] });
      const app = make();
      const { nonce } = await begin(app, 'discord');
      const res = await finish(app, assertion(nonce, { sub: 'discord:777', provider: 'discord', username: 'dnick' }), nonce);
      const cookie = `${SESSION_COOKIE}=${valueOf(cookieNamed(res, SESSION_COOKIE), SESSION_COOKIE)}`;
      const session = sessionSchema.parse((await (await client(app)).get('/api/v1/session').set('Cookie', cookie)).body);
      expect(session).toMatchObject({ authenticated: true, principal: { uid: 'discord:777', displayName: 'dnick', method: 'oauth:discord' }, permissions: ['tool:inspect'] });
      expect(lookups).toEqual(['discord:777']);
    });

    describe('the name shown for the person comes from the provider, so it is cleaned', () => {
      const shown = async (username: unknown): Promise<unknown> => {
        const app = make();
        const { nonce } = await begin(app);
        const res = await finish(app, assertion(nonce, { username }), nonce);
        return verifyToken<any>(valueOf(cookieNamed(res, SESSION_COOKIE), SESSION_COOKIE), SESSION_SECRET)?.displayName;
      };

      it('drops control characters (including line breaks and escape) and trims the ends', async () => {
        expect(await shown('  cast\u0007iron\r\n\u001b[31m\u007f ')).toBe('castiron[31m');
      });
      it('keeps at most 64 characters', async () => {
        expect(await shown('x'.repeat(100))).toBe('x'.repeat(64));
        expect(await shown('y'.repeat(64))).toBe('y'.repeat(64));
      });
      it('cuts to 64 after cleaning, so control characters do not use up the allowance', async () => {
        expect(await shown(`\u0001${'z'.repeat(64)}`)).toBe('z'.repeat(64));
      });
      it.each([['only spaces and control characters', ' \u0000\t\n '], ['an empty name', ''], ['a number', 42], ['a list', ['a']]])('%s: no name, so the platform ID is shown', async (_n, username) => {
        expect(await shown(username)).toBeUndefined();
      });
    });

    it('a session without a username shows the platform ID', async () => {
      const app = make();
      const { nonce } = await begin(app);
      const res = await finish(app, assertion(nonce, { username: undefined }), nonce);
      expect(verifyToken<any>(valueOf(cookieNamed(res, SESSION_COOKIE), SESSION_COOKIE), SESSION_SECRET)).not.toHaveProperty('displayName');
    });

    it('is Secure over HTTPS', async () => {
      const app = make();
      const { nonce } = await begin(app);
      const res = await (await client(app)).get('/auth/callback').query({ assertion: assertion(nonce) }).set('Cookie', `${LOGIN_NONCE_COOKIE}=${nonce}`).set('x-forwarded-proto', 'https');
      expect(cookieNamed(res, SESSION_COOKIE)).toMatch(/Secure/i);
    });

    describe('rejects, sending the visitor to /login?error=invalid_login with no session', () => {
      const rejected = (res: { status: number; headers: Record<string, unknown> }, reason?: string) => {
        expect(res.status).toBe(302);
        expect(res.headers.location).toBe('/login?error=invalid_login');
        expect(cookieNamed(res, SESSION_COOKIE)).toBeUndefined();
        expect(cookieNamed(res, LOGIN_NONCE_COOKIE)).toMatch(/Max-Age=0/);
        if (reason) expect(logged.slice(mark).join('\n')).toContain(`"reason":"${reason}"`);
      };

      it('a replayed assertion (the second use of a jti)', async () => {
        const app = make();
        const { nonce } = await begin(app);
        const token = assertion(nonce, { jti: 'one-time' });
        expect((await finish(app, token, nonce)).headers.location).toBe('/tools/compare?a=root');
        rejected(await finish(app, token, nonce), 'replayed');
      });

      it('a nonce cookie that does not match nonceHash (another browser started the sign-in)', async () => {
        const app = make();
        const mine = await begin(app);
        const other = await begin(app);
        rejected(await finish(app, assertion(mine.nonce), other.nonce), 'nonce_mismatch');
      });

      it('no nonce cookie at all (the assertion URL was opened somewhere else)', async () => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce)), 'no_nonce_cookie');
      });

      it('an expired assertion', async () => {
        const app = make();
        const { nonce } = await begin(app);
        const now = Math.floor(Date.now() / 1000);
        rejected(await finish(app, assertion(nonce, {}, 60, now - 120), nonce), 'invalid_assertion');
      });

      it('an assertion for another client', async () => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { client: 'other-app' }), nonce), 'wrong_client');
      });

      it.each(['//evil.example', 'https://evil.example/', '/\\evil.example', 'tools', '', '/a\nb'])('a returnTo that is not a path starting with a single "/": %j', async (returnTo) => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { returnTo }), nonce), 'bad_return_to');
      });

      it('a missing returnTo', async () => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { returnTo: undefined }), nonce), 'bad_return_to');
      });

      it('an assertion signed with another secret', async () => {
        const app = make();
        const { nonce } = await begin(app);
        const forged = issueToken({ purpose: LOGIN_ASSERTION_PURPOSE, sub: OPERATOR, provider: 'twitch', client: 'admin-ui', nonceHash: nonceHashOf(nonce), returnTo: '/', jti: 'f' }, 'not-the-secret', 60);
        rejected(await finish(app, forged, nonce), 'invalid_assertion');
      });

      it('an assertion signed with the session secret', async () => {
        const app = make();
        const { nonce } = await begin(app);
        const forged = issueToken({ purpose: LOGIN_ASSERTION_PURPOSE, sub: OPERATOR, provider: 'twitch', client: 'admin-ui', nonceHash: nonceHashOf(nonce), returnTo: '/', jti: 'f' }, SESSION_SECRET, 60);
        rejected(await finish(app, forged, nonce), 'invalid_assertion');
      });

      it.each([
        ['a sign-in request', LOGIN_REQUEST_PURPOSE],
        ['a state token', LOGIN_STATE_PURPOSE],
        ['a token without a purpose', undefined],
      ])('%s presented as an assertion (another purpose)', async (_n, purpose) => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { purpose }), nonce), 'wrong_purpose');
      });

      it('a real login request token presented as an assertion', async () => {
        const app = make();
        const { nonce, request } = await begin(app);
        rejected(await finish(app, request, nonce), 'wrong_purpose');
      });

      it('a provider that is not enabled', async () => {
        const app = make({ ADMIN_UI_LOGIN_PROVIDERS: 'twitch' });
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { sub: 'discord:1', provider: 'discord' }), nonce), 'provider_not_enabled');
      });

      it.each([
        ['an ID of another provider', 'discord:1'],
        ['no ID', 'twitch:'],
        ['no provider prefix', '91960688'],
        ['a space in the ID', 'twitch:12 34'],
        ['a colon in the ID', 'twitch:12:34'],
        ['an ID of 65 characters', `twitch:${'1'.repeat(65)}`],
        ['a sub that is not a string', 5],
      ])('a subject with %s', async (_n, sub) => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { sub }), nonce), 'bad_subject');
      });

      it.each([['upper case', 'A'.repeat(64)], ['short', 'abc'], ['absent', undefined]])('a nonce hash that is %s', async (_n, nonceHash) => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { nonceHash }), nonce), 'bad_nonce_hash');
      });

      it.each([['absent', undefined], ['empty', ''], ['too long', 'x'.repeat(101)], ['not a string', 7]])('a jti that is %s', async (_n, jti) => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce, { jti }), nonce), 'bad_jti');
      });

      it('no assertion, an empty one, garbage, or the parameter given twice', async () => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, undefined, nonce), 'no_assertion');
        rejected(await finish(app, '', nonce), 'no_assertion');
        rejected(await finish(app, 'not-a-token', nonce), 'invalid_assertion');
        mark = logged.length;
        const twice = await (await client(app)).get(`/auth/callback?assertion=${assertion(nonce)}&assertion=${assertion(nonce)}`).set('Cookie', `${LOGIN_NONCE_COOKIE}=${nonce}`);
        rejected(twice, 'no_assertion');
        mark = logged.length;
        const nested = await (await client(app)).get(`/auth/callback?assertion[a]=${assertion(nonce)}`).set('Cookie', `${LOGIN_NONCE_COOKIE}=${nonce}`);
        rejected(nested, 'no_assertion');
      });

      it('a nonce cookie that is not for this assertion even when it is well formed', async () => {
        const app = make();
        const { nonce } = await begin(app);
        rejected(await finish(app, assertion(nonce), `${nonce}x`), 'nonce_mismatch');
        rejected(await finish(app, assertion(nonce), 'x'.repeat(201)), 'no_nonce_cookie');
      });
    });

    it('a stolen assertion used without the cookie cannot burn it: the right browser can still finish', async () => {
      const app = make();
      const { nonce } = await begin(app);
      const token = assertion(nonce, { jti: 'stolen' });
      expect((await finish(app, token)).headers.location).toBe('/login?error=invalid_login');
      expect((await finish(app, token, nonce)).headers.location).toBe('/tools/compare?a=root');
    });

    it('each sign-in is its own: a second sign-in with a new assertion works after the first', async () => {
      const app = make();
      for (let i = 0; i < 2; i++) {
        const { nonce } = await begin(app);
        expect((await finish(app, assertion(nonce), nonce)).status).toBe(302);
      }
    });

    describe('back from a sign-in that failed or was cancelled', () => {
      it.each(['access_denied', 'login_failed'])('?error=%s goes to the login page with the same code, and removes the nonce cookie', async (code) => {
        const res = await (await client(make())).get('/auth/callback').query({ error: code });
        expect(res.status).toBe(302);
        expect(res.headers.location).toBe(`/login?error=${code}`);
        expect(cookieNamed(res, LOGIN_NONCE_COOKIE)).toMatch(/Max-Age=0/);
        expect(cookieNamed(res, SESSION_COOKIE)).toBeUndefined();
      });

      it('any other ?error= value is shown as login_failed and never echoed', async () => {
        const res = await (await client(make())).get('/auth/callback').query({ error: '<script>alert(1)</script>' });
        expect(res.headers.location).toBe('/login?error=login_failed');
      });

      it('an error next to an assertion wins: nothing is signed in', async () => {
        const app = make();
        const { nonce } = await begin(app);
        const res = await (await client(app)).get('/auth/callback').query({ error: 'access_denied', assertion: assertion(nonce) }).set('Cookie', `${LOGIN_NONCE_COOKIE}=${nonce}`);
        expect(res.headers.location).toBe('/login?error=access_denied');
        expect(cookieNamed(res, SESSION_COOKIE)).toBeUndefined();
      });
    });

    it('answers 404 when OAuth sign-in is not set up', async () => {
      const app = make({ OPERATOR_LOGIN_SECRET: undefined });
      const res = await (await client(app)).get('/auth/callback').query({ assertion: 'x' });
      expect(res.status).toBe(404);
      expect(apiErrorSchema.parse(res.body).error.code).toBe('not_found');
    });

    it('is a GET route only', async () => {
      const app = make();
      expect((await (await client(app)).post('/auth/callback').set('Content-Type', 'application/json').send({})).status).toBe(404);
      expect((await (await client(app)).post('/auth/login/twitch').set('Content-Type', 'application/json').send({})).status).toBe(404);
    });
  });

  describe('permissions of a signed-in human (TA 7.5)', () => {
    /** Signs in as `uid` through the real routes and returns the session cookie. */
    async function signIn(app: ReturnType<typeof make>, uid: string, provider = 'twitch'): Promise<string> {
      const { nonce } = await begin(app, provider);
      const res = await finish(app, assertion(nonce, { sub: uid, provider }), nonce);
      return `${SESSION_COOKIE}=${valueOf(cookieNamed(res, SESSION_COOKIE), SESSION_COOKIE)}`;
    }
    const sessionOf = async (app: ReturnType<typeof make>, cookie: string) =>
      sessionSchema.parse((await (await client(app)).get('/api/v1/session').set('Cookie', cookie)).body);

    it('an ID in ADMIN_UI_OPERATORS gets every module permission, and no row is read', async () => {
      const app = make();
      const cookie = await signIn(app, OPERATOR);
      expect((await sessionOf(app, cookie)).permissions).toEqual(['tool:inspect']);
      expect(lookups).toEqual([]);
    });

    it('otherwise the roles of the auth_users row are mapped through ADMIN_UI_ROLE_PERMISSIONS (default: admin gives tool:inspect)', async () => {
      rows.set('twitch:5', { roles: ['admin'] });
      const app = make();
      const session = await sessionOf(app, await signIn(app, 'twitch:5'));
      expect(session.permissions).toEqual(['tool:inspect']);
      expect(session.modules).toEqual([expect.objectContaining({ id: 'tools', permitted: true })]);
      expect(lookups).toEqual(['twitch:5']);
    });

    it('uses a configured role map', async () => {
      rows.set('twitch:5', { roles: ['tooling'] });
      rows.set('twitch:6', { roles: ['admin'] });
      const app = make({ ADMIN_UI_ROLE_PERMISSIONS: '{"tooling":["tool:inspect"]}' });
      expect((await sessionOf(app, await signIn(app, 'twitch:5'))).permissions).toEqual(['tool:inspect']);
      expect((await sessionOf(app, await signIn(app, 'twitch:6'))).permissions).toEqual([]);
    });

    it.each([
      ['a banned person with the admin role', { roles: ['admin'], status: 'banned' }],
      ['a person with only other roles', { roles: ['moderator'] }],
      ['a person with no roles', { roles: [] }],
    ])('%s: signed in, no permissions, module not permitted, and the API says 403 with their ID', async (_n, row) => {
      rows.set('twitch:7', row);
      const app = make();
      const cookie = await signIn(app, 'twitch:7');
      expect(await sessionOf(app, cookie)).toMatchObject({ authenticated: true, principal: { uid: 'twitch:7' }, permissions: [], modules: [{ id: 'tools', permitted: false }] });
      const api = await (await client(app)).get('/api/v1/tools/ping').set('Cookie', cookie);
      expect(api.status).toBe(403);
      expect(api.body.error.details).toEqual({ uid: 'twitch:7', permission: 'tool:inspect' });
    });

    it('a person with no row and not listed: signed in with no permissions', async () => {
      const app = make();
      const cookie = await signIn(app, 'twitch:404');
      expect(await sessionOf(app, cookie)).toMatchObject({ authenticated: true, principal: { uid: 'twitch:404', method: 'oauth:twitch' }, permissions: [] });
      expect((await (await client(app)).get('/api/v1/tools/ping').set('Cookie', cookie)).status).toBe(403);
    });

    it('reads are cached: two requests in a minute read the row once', async () => {
      rows.set('twitch:5', { roles: ['admin'] });
      const app = make();
      const cookie = await signIn(app, 'twitch:5');
      await sessionOf(app, cookie);
      await sessionOf(app, cookie);
      await (await client(app)).get('/api/v1/tools/ping').set('Cookie', cookie);
      expect(lookups).toEqual(['twitch:5']);
    });

    it('a store that is down leaves the person signed in with no permissions, and logs it', async () => {
      const s = new AdminUiServer({
        env: ENV,
        modules: [toolsModule],
        tokenVerifier: { authenticate: async () => null, authenticateHash: async () => null },
        users: { getById: async () => { throw new Error('db down'); } },
      });
      servers.push(s);
      const app = s.getApp();
      const cookie = await signIn(app, 'twitch:5');
      expect(await sessionOf(app, cookie)).toMatchObject({ authenticated: true, permissions: [] });
      expect(logged.join('\n')).toContain('admin_ui.auth.users_unavailable');
    });

    it('a provider that is switched off ends the sessions it started', async () => {
      const cookie = await signIn(make(), OPERATOR);
      const narrowed = make({ ADMIN_UI_LOGIN_PROVIDERS: 'discord' });
      expect((await sessionOf(narrowed, cookie)).authenticated).toBe(false);
    });

    it('a session whose method and ID belong to different providers is not a session', async () => {
      const forged = issueToken({ uid: 'discord:1', method: 'oauth:twitch' }, SESSION_SECRET, 3600);
      expect((await sessionOf(make({ ADMIN_UI_OPERATORS: 'discord:1' }), `${SESSION_COOKIE}=${forged}`)).authenticated).toBe(false);
    });

    it('POST /auth/logout ends an OAuth session\'s cookie', async () => {
      const app = make();
      const res = await (await client(app)).post('/auth/logout').set('Content-Type', 'application/json').send({});
      expect(cookieNamed(res, SESSION_COOKIE)).toMatch(/Max-Age=0/);
    });
  });

  describe('/api/v1/session lists a provider only when sign-in is set up and the provider is enabled', () => {
    const methods = async (env: Record<string, string | undefined>) =>
      sessionSchema.parse((await (await client(make(env))).get('/api/v1/session')).body).loginMethods;

    it('both settings and the default providers: twitch, discord, then the token form', async () => {
      expect(await methods({})).toEqual(['twitch', 'discord', 'token']);
    });
    it('only the providers named in ADMIN_UI_LOGIN_PROVIDERS', async () => {
      expect(await methods({ ADMIN_UI_LOGIN_PROVIDERS: 'discord' })).toEqual(['discord', 'token']);
    });
    it('no OPERATOR_LOGIN_SECRET: the token form only', async () => {
      expect(await methods({ OPERATOR_LOGIN_SECRET: undefined })).toEqual(['token']);
    });
    it('no OAUTH_FLOW_PUBLIC_URL: the token form only', async () => {
      expect(await methods({ OAUTH_FLOW_PUBLIC_URL: undefined })).toEqual(['token']);
    });
    it('neither setting: the token form only', async () => {
      expect(await methods({ OPERATOR_LOGIN_SECRET: undefined, OAUTH_FLOW_PUBLIC_URL: undefined })).toEqual(['token']);
    });
  });

  describe('logs', () => {
    it('hold no assertion, nonce, cookie value, request, secret or token after sign-ins that worked and ones that did not', async () => {
      const app = make();
      const a = await begin(app);
      const good = assertion(a.nonce, { jti: 'log-1' });
      const ok = await finish(app, good, a.nonce);
      await finish(app, good, a.nonce); // replay
      const b = await begin(app);
      await finish(app, assertion(b.nonce, { client: 'x' }), b.nonce);
      await (await client(app)).get('/auth/callback').query({ error: 'access_denied' });
      const sessionCookie = valueOf(cookieNamed(ok, SESSION_COOKIE), SESSION_COOKIE);
      await (await client(app)).get('/api/v1/session').set('Cookie', `${SESSION_COOKIE}=${sessionCookie}`);

      const output = logged.join('\n');
      expect(output).toContain('admin_ui.auth.login_started');
      expect(output).toContain('admin_ui.auth.login"');
      expect(output).toContain('admin_ui.auth.login_rejected');
      for (const secret of [good, a.nonce, b.nonce, a.request!, b.request!, sessionCookie, LOGIN_SECRET, SESSION_SECRET, MCP_TOKEN, 'dbpass-fake']) {
        expect(output).not.toContain(secret);
      }
    });
  });
});

describe('loginReturnTo', () => {
  it('keeps a path of the application and sends everything else to "/"', () => {
    expect(loginReturnTo('/tools/compare?a=root')).toBe('/tools/compare?a=root');
    expect(loginReturnTo('/tools#x')).toBe('/tools#x');
    for (const bad of [undefined, null, 5, ['/a'], '', 'tools', '//x', '/login', '/login/', '/auth', '/auth/x', '/api', '/api/v1/session']) {
      expect(loginReturnTo(bad)).toBe('/');
    }
  });

  it('does not mistake a longer name for an excluded prefix', () => {
    expect(loginReturnTo('/loginx')).toBe('/loginx');
    expect(loginReturnTo('/authors')).toBe('/authors');
    expect(loginReturnTo('/apiary')).toBe('/apiary');
  });
});
