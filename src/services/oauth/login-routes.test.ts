import express from 'express';
import type request from 'supertest';
import { closeLoopbackServers, loopbackClient } from '../../common/__tests__/support/loopback-client';
import {
  LOGIN_ASSERTION_PURPOSE,
  LOGIN_REQUEST_PURPOSE,
  LOGIN_STATE_PURPOSE,
  nonceHashOf,
  type LoginAssertionPayload,
  type LoginStatePayload,
} from '../../common/security/operator-login';
import { issueToken, verifyToken } from '../../common/security/signed-token';
import { mountOAuthRoutes } from './routes';
import {
  DEFAULT_LOGIN_SCOPES,
  createOperatorLoginRouter,
  mountOperatorLoginRoutes,
  parseLoginClients,
  type OperatorLoginSettings,
} from './login-routes';
import { ProviderRegistry } from './provider-registry';
import type { OAuthProvider, ProviderUserIdentity, TokenPayload } from './types';
import type { IAuthTokenStoreV2 } from './auth-token-store';
import type { IConfig } from '../../types';

const SECRET = 'login-secret-for-tests';
const OTHER_SECRET = 'some-other-secret';
const BASE = 'https://oauth.example.test';
const CLIENT_URL = 'https://admin.example.test/auth/callback';
const NOW = 1_800_000_000;
const NONCE_HASH = nonceHashOf('browser-nonce');
const RETURN_TO = '/tools/compare?a=root&b=tool-gateway';
const PROVIDER_TOKEN = 'PROVIDER-ACCESS-TOKEN-0123456789';

const settings: OperatorLoginSettings = { secret: SECRET, redirectBase: BASE, clients: `admin-ui=${CLIENT_URL}` };

interface Stub extends OAuthProvider {
  authorizeCalls: Array<Parameters<OAuthProvider['getAuthorizeUrl']>[0]>;
  exchangeCalls: Array<Parameters<OAuthProvider['exchangeCodeForToken']>[0]>;
  identityCalls: TokenPayload[];
  revokeCalls: TokenPayload[];
}

function stubProvider(key: string, over: Partial<OAuthProvider> = {}, identity: () => Promise<ProviderUserIdentity> = async () => ({ id: '12345', username: 'Cast Iron' })): Stub {
  const stub: Stub = {
    key,
    displayName: key,
    authorizeCalls: [],
    exchangeCalls: [],
    identityCalls: [],
    revokeCalls: [],
    async getAuthorizeUrl(params) {
      stub.authorizeCalls.push(params);
      return `https://provider.example/authorize?state=${encodeURIComponent(params.state)}&redirect_uri=${encodeURIComponent(params.redirectUri ?? '')}`;
    },
    async exchangeCodeForToken(params): Promise<TokenPayload> {
      stub.exchangeCalls.push(params);
      return { accessToken: PROVIDER_TOKEN, refreshToken: 'PROVIDER-REFRESH-TOKEN', tokenType: 'oauth' };
    },
    async getUserIdentity(token) {
      stub.identityCalls.push(token);
      return identity();
    },
    async revokeToken(token) {
      stub.revokeCalls.push(token);
    },
    ...over,
  };
  return stub;
}

const cfg: IConfig = { port: 0, logLevel: 'error', twitchScopes: [], twitchChannels: [], oauthStateSecret: 'state-secret' };

function setup(opts: { settings?: OperatorLoginSettings; providers?: OAuthProvider[]; scopes?: Record<string, string[]> } = {}) {
  const clock = { t: NOW };
  let jtiCounter = 0;
  const log = { info: jest.fn(), warn: jest.fn() };
  const twitch = stubProvider('twitch');
  const discord = stubProvider('discord', {}, async () => ({ id: '777', username: 'dnick' }));
  const registry = new ProviderRegistry();
  for (const p of opts.providers ?? [twitch, discord]) registry.register(p);
  const store: IAuthTokenStoreV2 = {
    getAuthToken: jest.fn(async () => null),
    putAuthToken: jest.fn(async () => undefined),
  };
  const app = express();
  // The order oauth-service.ts uses: sign-in first, then the generic routes with a token store.
  mountOperatorLoginRoutes(app, registry, opts.settings ?? settings, {
    now: () => clock.t,
    newJti: () => `jti-${++jtiCounter}`,
    logger: log,
    ...(opts.scopes && { scopes: opts.scopes }),
  });
  mountOAuthRoutes(app as any, cfg, registry, '/oauth', store);
  return { app, clock, log, twitch, discord, store, registry };
}

function signedRequest(over: Record<string, unknown> = {}, secret = SECRET, now = NOW, ttl = 600): string {
  return issueToken(
    { purpose: LOGIN_REQUEST_PURPOSE, client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: RETURN_TO, ...over },
    secret,
    ttl,
    now,
  );
}

function signedState(over: Record<string, unknown> = {}, secret = SECRET, now = NOW, ttl = 600): string {
  return issueToken(
    { purpose: LOGIN_STATE_PURPOSE, provider: 'twitch', client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: RETURN_TO, ...over },
    secret,
    ttl,
    now,
  );
}

const start = async (app: express.Express, provider: string, req: string | undefined) =>
  (await loopbackClient(app)).get(`/oauth/login/${provider}/start`).query(req === undefined ? {} : { request: req });

const callback = async (app: express.Express, provider: string, query: Record<string, string>) =>
  (await loopbackClient(app)).get(`/oauth/login/${provider}/callback`).query(query);

afterEach(async () => {
  await closeLoopbackServers();
});

function location(res: request.Response): URL {
  return new URL(String(res.header.location));
}

describe('parseLoginClients', () => {
  it('parses name=url pairs, trims, lower-cases names and normalises URLs', () => {
    const { clients, invalid } = parseLoginClients(' Admin-UI = https://admin.example.test/auth/callback , other=http://localhost:3020/auth/callback?x=1 ');
    expect(invalid).toEqual([]);
    expect([...clients.entries()]).toEqual([
      ['admin-ui', 'https://admin.example.test/auth/callback'],
      ['other', 'http://localhost:3020/auth/callback?x=1'],
    ]);
  });

  it('stores the URL in its normalised form, the one a redirect will use', () => {
    const { clients } = parseLoginClients('a=https://admin.example.test, b=HTTPS://Admin.Example.test:443/x/../auth/callback');
    expect(clients.get('a')).toBe('https://admin.example.test/');
    expect(clients.get('b')).toBe('https://admin.example.test/auth/callback');
  });

  it.each([
    ['no equals sign', 'admin-ui'],
    ['empty name', '=https://a.example/cb'],
    ['bad name', 'Ad min=https://a.example/cb'],
    ['name too long', `${'a'.repeat(33)}=https://a.example/cb`],
    ['relative URL', 'admin-ui=/auth/callback'],
    ['javascript URL', 'admin-ui=javascript:alert(1)'],
    ['ftp URL', 'admin-ui=ftp://a.example/cb'],
    ['credentials in URL', 'admin-ui=https://user:pw@a.example/cb'],
    ['fragment in URL', 'admin-ui=https://a.example/cb#x'],
    ['empty URL', 'admin-ui='],
  ])('drops an entry with %s and reports it without the URL', (_n, raw) => {
    const { clients, invalid } = parseLoginClients(raw);
    expect(clients.size).toBe(0);
    expect(invalid).toHaveLength(1);
    expect(invalid[0]).not.toContain('example');
  });

  it('keeps the good entries next to a bad one, and treats unset or empty as no clients', () => {
    const { clients, invalid } = parseLoginClients('bad,admin-ui=https://a.example/cb');
    expect([...clients.keys()]).toEqual(['admin-ui']);
    expect(invalid).toHaveLength(1);
    expect(parseLoginClients(undefined).clients.size).toBe(0);
    expect(parseLoginClients('').clients.size).toBe(0);
    expect(parseLoginClients(' , ,').invalid).toEqual([]);
  });
});

describe('default sign-in scopes', () => {
  it('asks Twitch for nothing and Discord for identify only', () => {
    expect(DEFAULT_LOGIN_SCOPES).toEqual({ twitch: [], discord: ['identify'] });
    expect(Object.isFrozen(DEFAULT_LOGIN_SCOPES)).toBe(true);
  });
});

describe('operator sign-in routes: when sign-in is off', () => {
  it.each([undefined, '', '   '])('answers 503 operator_login_disabled on start and callback when the secret is %j', async (secret) => {
    const { app, twitch, log } = setup({ settings: { ...settings, secret } });
    const s = await start(app, 'twitch', signedRequest());
    const c = await callback(app, 'twitch', { code: 'c', state: signedState() });
    for (const res of [s, c]) {
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: 'operator_login_disabled' });
      expect(res.header['cache-control']).toBe('no-store');
    }
    expect(twitch.authorizeCalls).toHaveLength(0);
    expect(twitch.exchangeCalls).toHaveLength(0);
    expect(log.warn).not.toHaveBeenCalled(); // off is a normal state, not a warning
  });

  it.each([
    ['no redirect base', { redirectBase: undefined }, 'OPERATOR_LOGIN_REDIRECT_BASE'],
    ['a redirect base that is not http(s)', { redirectBase: 'ftp://oauth.example.test' }, 'OPERATOR_LOGIN_REDIRECT_BASE'],
    ['no clients', { clients: undefined }, 'OPERATOR_LOGIN_CLIENTS'],
    ['only unusable clients', { clients: 'admin-ui=/relative' }, 'OPERATOR_LOGIN_CLIENTS'],
  ] as const)('answers 503 operator_login_misconfigured with %s, and the log names the setting', async (_n, patch, name) => {
    const { app, twitch, log } = setup({ settings: { ...settings, ...patch } });
    const res = await start(app, 'twitch', signedRequest());
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'operator_login_misconfigured' });
    expect(twitch.authorizeCalls).toHaveLength(0);
    expect(JSON.stringify(log.warn.mock.calls)).toContain(name);
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(SECRET);
  });

  it('warns about a bad client entry and still serves the good ones', async () => {
    const { app, log } = setup({ settings: { ...settings, clients: `broken,admin-ui=${CLIENT_URL}` } });
    expect(log.warn).toHaveBeenCalledWith('oauth.login.clients_invalid', expect.objectContaining({ setting: 'OPERATOR_LOGIN_CLIENTS' }));
    expect((await start(app, 'twitch', signedRequest())).status).toBe(302);
  });

  it('does not answer when the router is used on its own and the path is not a sign-in path', async () => {
    const app = express();
    app.use('/oauth/login', createOperatorLoginRouter(new ProviderRegistry(), settings));
    const res = await (await loopbackClient(app)).get('/oauth/login/twitch/elsewhere');
    expect(res.status).toBe(404);
  });
});

describe('GET /oauth/login/:provider/start', () => {
  it('redirects a valid request to the provider with a signed state, no scopes for Twitch and the sign-in redirect URI', async () => {
    const { app, twitch, store } = setup();
    const res = await start(app, 'twitch', signedRequest());
    expect(res.status).toBe(302);
    expect(res.header['cache-control']).toBe('no-store');

    expect(twitch.authorizeCalls).toHaveLength(1);
    const call = twitch.authorizeCalls[0];
    expect(call.scopes).toEqual([]);
    expect(call.redirectUri).toBe(`${BASE}/oauth/login/twitch/callback`);
    expect(call.identity).toBe('login');
    expect(call.mode).toBe('redirect');

    const url = location(res);
    expect(url.origin).toBe('https://provider.example');
    expect(url.searchParams.get('redirect_uri')).toBe(`${BASE}/oauth/login/twitch/callback`);
    expect(url.searchParams.get('state')).toBe(call.state);
    expect(store.getAuthToken).not.toHaveBeenCalled();
    expect(store.putAuthToken).not.toHaveBeenCalled();
  });

  it('puts purpose, provider, client, nonce hash and returnTo in the state, valid for ten minutes', async () => {
    const { app, twitch } = setup();
    await start(app, 'twitch', signedRequest());
    const state = verifyToken<LoginStatePayload>(twitch.authorizeCalls[0].state, SECRET, NOW);
    expect(state).toEqual({
      purpose: LOGIN_STATE_PURPOSE,
      provider: 'twitch',
      client: 'admin-ui',
      nonceHash: NONCE_HASH,
      returnTo: RETURN_TO,
      iat: NOW,
      exp: NOW + 600,
    });
    expect(verifyToken(twitch.authorizeCalls[0].state, SECRET, NOW + 599)).not.toBeNull();
    expect(verifyToken(twitch.authorizeCalls[0].state, SECRET, NOW + 600)).toBeNull();
    expect(verifyToken(twitch.authorizeCalls[0].state, OTHER_SECRET, NOW)).toBeNull();
  });

  it('asks Discord for identify only', async () => {
    const { app, discord } = setup();
    const res = await start(app, 'discord', signedRequest());
    expect(res.status).toBe(302);
    expect(discord.authorizeCalls[0].scopes).toEqual(['identify']);
    expect(discord.authorizeCalls[0].redirectUri).toBe(`${BASE}/oauth/login/discord/callback`);
  });

  it('hands the provider a copy of the scopes, so the shared defaults cannot be changed by an adapter', async () => {
    const { app, discord } = setup();
    discord.getAuthorizeUrl = async (params) => {
      params.scopes!.push('bot');
      return 'https://provider.example/authorize';
    };
    await start(app, 'discord', signedRequest());
    expect(DEFAULT_LOGIN_SCOPES.discord).toEqual(['identify']);
  });

  it('is case-insensitive about the provider and always signs the lower-case key', async () => {
    const { app, twitch } = setup();
    const res = await start(app, 'TWITCH', signedRequest());
    expect(res.status).toBe(302);
    expect(verifyToken<LoginStatePayload>(twitch.authorizeCalls[0].state, SECRET, NOW)?.provider).toBe('twitch');
    expect(twitch.authorizeCalls[0].redirectUri).toBe(`${BASE}/oauth/login/twitch/callback`);
  });

  it('builds the redirect URI from a base with trailing slashes or a path prefix', async () => {
    const a = setup({ settings: { ...settings, redirectBase: `${BASE}///` } });
    await start(a.app, 'twitch', signedRequest());
    expect(a.twitch.authorizeCalls[0].redirectUri).toBe(`${BASE}/oauth/login/twitch/callback`);
    const b = setup({ settings: { ...settings, redirectBase: `${BASE}/gateway` } });
    await start(b.app, 'twitch', signedRequest());
    expect(b.twitch.authorizeCalls[0].redirectUri).toBe(`${BASE}/gateway/oauth/login/twitch/callback`);
  });

  describe('rejects a request that is', () => {
    const cases: Array<[string, () => string | undefined]> = [
      ['missing', () => undefined],
      ['empty', () => ''],
      ['not a token', () => 'not-a-token'],
      ['signed with another secret', () => signedRequest({}, OTHER_SECRET)],
      ['expired', () => signedRequest({}, SECRET, NOW - 1000)],
      ['expiring exactly now', () => signedRequest({}, SECRET, NOW - 600)],
      ['a state token (another purpose)', () => signedState()],
      ['an assertion token (another purpose)', () => issueToken({ purpose: LOGIN_ASSERTION_PURPOSE, sub: 'twitch:1', provider: 'twitch', client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: '/', jti: 'j' }, SECRET, 60, NOW)],
      ['without a purpose', () => issueToken({ client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: RETURN_TO }, SECRET, 600, NOW)],
      ['without a client', () => signedRequest({ client: undefined })],
      ['with a client that is not a string', () => signedRequest({ client: 7 })],
      ['with a bad nonce hash', () => signedRequest({ nonceHash: 'abc' })],
      ['with an upper-case nonce hash', () => signedRequest({ nonceHash: NONCE_HASH.toUpperCase() })],
      ['without returnTo', () => signedRequest({ returnTo: undefined })],
      ['with an absolute returnTo', () => signedRequest({ returnTo: 'https://evil.example/' })],
      ['with a protocol-relative returnTo', () => signedRequest({ returnTo: '//evil.example' })],
      ['with a backslash returnTo', () => signedRequest({ returnTo: '/\\evil.example' })],
    ];
    it.each(cases)('%s: 400 invalid_request and nothing is sent to the provider', async (_n, make) => {
      const { app, twitch, log } = setup();
      const res = await start(app, 'twitch', make());
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_request' });
      expect(twitch.authorizeCalls).toHaveLength(0);
      expect(log.warn).toHaveBeenCalledWith('oauth.login.start_rejected', expect.objectContaining({ reason: 'invalid_request' }));
    });

    it('given twice (an array): 400 invalid_request', async () => {
      const { app, twitch } = setup();
      const res = await (await loopbackClient(app)).get(`/oauth/login/twitch/start?request=${signedRequest()}&request=${signedRequest()}`);
      expect(res.status).toBe(400);
      expect(twitch.authorizeCalls).toHaveLength(0);
    });
  });

  it('rejects a client that is not in the allowlist: 403 client_not_allowed', async () => {
    const { app, twitch, log } = setup();
    const res = await start(app, 'twitch', signedRequest({ client: 'evil' }));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'client_not_allowed' });
    expect(twitch.authorizeCalls).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith('oauth.login.start_rejected', expect.objectContaining({ reason: 'client_not_allowed', client: 'evil' }));
  });

  it('does not accept a client name that only matches an Object.prototype key', async () => {
    const { app } = setup();
    for (const client of ['constructor', '__proto__', 'toString']) {
      expect((await start(app, 'twitch', signedRequest({ client }))).status).toBe(403);
    }
  });

  it('answers 404 unknown_provider for a provider that is not registered, is not a sign-in provider, or cannot say who a user is', async () => {
    const noIdentity = stubProvider('twitch', { getUserIdentity: undefined });
    const other = stubProvider('mockprov');
    const a = setup({ providers: [other] });
    expect((await start(a.app, 'twitch', signedRequest())).status).toBe(404); // not registered
    expect((await start(a.app, 'mockprov', signedRequest())).status).toBe(404); // registered, not a sign-in provider
    expect(other.authorizeCalls).toHaveLength(0);
    const b = setup({ providers: [noIdentity] });
    const res = await start(b.app, 'twitch', signedRequest());
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'unknown_provider' });
    expect(noIdentity.authorizeCalls).toHaveLength(0);
  });

  it('can be given its own provider scopes', async () => {
    const other = stubProvider('mockprov');
    const { app } = setup({ providers: [other], scopes: { mockprov: ['openid'] } });
    expect((await start(app, 'mockprov', signedRequest())).status).toBe(302);
    expect(other.authorizeCalls[0].scopes).toEqual(['openid']);
  });

  it('answers 500 login_failed without echoing the error when the provider cannot build a URL', async () => {
    const broken = stubProvider('twitch', { getAuthorizeUrl: async () => { throw new Error('Missing TWITCH_CLIENT_ID secret-detail'); } });
    const { app, log } = setup({ providers: [broken] });
    const res = await start(app, 'twitch', signedRequest());
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'login_failed' });
    expect(JSON.stringify(res.body)).not.toContain('secret-detail');
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('secret-detail');
  });
});

describe('GET /oauth/login/:provider/callback', () => {
  it('reads who signed in and redirects to the allowlisted URL with a 60-second assertion', async () => {
    const { app, twitch, store } = setup();
    const res = await callback(app, 'twitch', { code: 'auth-code', state: signedState() });
    expect(res.status).toBe(302);
    expect(res.header['cache-control']).toBe('no-store');

    const url = location(res);
    expect(`${url.origin}${url.pathname}`).toBe(CLIENT_URL);
    expect([...url.searchParams.keys()]).toEqual(['assertion']);
    const assertion = url.searchParams.get('assertion')!;
    expect(verifyToken<LoginAssertionPayload>(assertion, SECRET, NOW)).toEqual({
      purpose: LOGIN_ASSERTION_PURPOSE,
      sub: 'twitch:12345',
      provider: 'twitch',
      username: 'Cast Iron',
      client: 'admin-ui',
      nonceHash: NONCE_HASH,
      returnTo: RETURN_TO,
      jti: 'jti-1',
      iat: NOW,
      exp: NOW + 60,
    });

    expect(twitch.exchangeCalls).toEqual([{ code: 'auth-code', redirectUri: `${BASE}/oauth/login/twitch/callback`, identity: 'login' }]);
    expect(twitch.identityCalls).toHaveLength(1);
    expect(twitch.identityCalls[0].accessToken).toBe(PROVIDER_TOKEN);
    // Never stored: not through the generic routes' store that sits behind the sign-in routes.
    expect(store.putAuthToken).not.toHaveBeenCalled();
    expect(store.getAuthToken).not.toHaveBeenCalled();
  });

  it('issues an assertion that lives 59 seconds and is dead at 60', async () => {
    const { app } = setup();
    const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
    const assertion = location(res).searchParams.get('assertion')!;
    expect(verifyToken(assertion, SECRET, NOW + 59)).not.toBeNull();
    expect(verifyToken(assertion, SECRET, NOW + 60)).toBeNull();
    expect(verifyToken(assertion, OTHER_SECRET, NOW)).toBeNull();
  });

  it('never puts the provider token, the code or the state in the redirect or the assertion', async () => {
    const { app } = setup();
    const state = signedState();
    const res = await callback(app, 'twitch', { code: 'auth-code-xyz', state });
    const header = String(res.header.location);
    for (const secret of [PROVIDER_TOKEN, 'PROVIDER-REFRESH-TOKEN', 'auth-code-xyz', state]) expect(header).not.toContain(secret);
    const assertion = location(res).searchParams.get('assertion')!;
    const body = Buffer.from(assertion.split('.')[0], 'base64url').toString('utf8');
    for (const secret of [PROVIDER_TOKEN, 'PROVIDER-REFRESH-TOKEN', 'auth-code-xyz']) expect(body).not.toContain(secret);
  });

  it('signs in a Discord user the same way', async () => {
    const { app, discord } = setup();
    const res = await callback(app, 'discord', { code: 'c', state: signedState({ provider: 'discord' }) });
    expect(res.status).toBe(302);
    const payload = verifyToken<LoginAssertionPayload>(location(res).searchParams.get('assertion')!, SECRET, NOW)!;
    expect(payload.sub).toBe('discord:777');
    expect(payload.provider).toBe('discord');
    expect(payload.username).toBe('dnick');
    expect(discord.exchangeCalls[0].redirectUri).toBe(`${BASE}/oauth/login/discord/callback`);
  });

  it('gives every sign-in its own jti', async () => {
    const { app } = setup();
    const ids = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
      ids.add(verifyToken<LoginAssertionPayload>(location(res).searchParams.get('assertion')!, SECRET, NOW)!.jti);
    }
    expect(ids.size).toBe(3);
  });

  it('keeps the query of the client URL and adds the assertion', async () => {
    const { app } = setup({ settings: { ...settings, clients: 'admin-ui=https://admin.example.test/auth/callback?via=oauth' } });
    const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
    const url = location(res);
    expect(url.searchParams.get('via')).toBe('oauth');
    expect(url.searchParams.get('assertion')).toBeTruthy();
  });

  it('leaves username out when the provider gives none, and cleans one that is odd', async () => {
    const make = (identity: ProviderUserIdentity) => setup({ providers: [stubProvider('twitch', {}, async () => identity)] });
    const payloadOf = async (identity: ProviderUserIdentity) => {
      const { app } = make(identity);
      const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
      return verifyToken<LoginAssertionPayload>(location(res).searchParams.get('assertion')!, SECRET, NOW)!;
    };
    expect('username' in (await payloadOf({ id: '1' }))).toBe(false);
    expect('username' in (await payloadOf({ id: '1', username: '   ' }))).toBe(false);
    expect((await payloadOf({ id: '1', username: 'a\u0000b\nc\u007fd' })).username).toBe('abcd');
    expect((await payloadOf({ id: '1', username: 'x'.repeat(100) })).username).toHaveLength(64);
  });

  describe('revokes the provider token when the adapter can', () => {
    it('after a successful sign-in, with the token it received', async () => {
      const { app, twitch } = setup();
      await callback(app, 'twitch', { code: 'c', state: signedState() });
      expect(twitch.revokeCalls).toHaveLength(1);
      expect(twitch.revokeCalls[0].accessToken).toBe(PROVIDER_TOKEN);
    });

    it('and ignores a failed revoke', async () => {
      const twitch = stubProvider('twitch', { revokeToken: async () => { throw new Error('revoke down'); } });
      const { app } = setup({ providers: [twitch] });
      const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
      expect(res.status).toBe(302);
      expect(location(res).searchParams.get('assertion')).toBeTruthy();
    });

    it('also when the identity read fails', async () => {
      const twitch = stubProvider('twitch', {}, async () => { throw new Error('boom'); });
      const { app } = setup({ providers: [twitch] });
      await callback(app, 'twitch', { code: 'c', state: signedState() });
      expect(twitch.revokeCalls).toHaveLength(1);
    });

    it('is optional: an adapter without revokeToken signs in fine', async () => {
      const twitch = stubProvider('twitch', { revokeToken: undefined });
      const { app } = setup({ providers: [twitch] });
      expect((await callback(app, 'twitch', { code: 'c', state: signedState() })).status).toBe(302);
    });
  });

  describe('rejects a state that is', () => {
    const cases: Array<[string, () => string | undefined]> = [
      ['missing', () => undefined],
      ['empty', () => ''],
      ['not a token', () => 'abc.def.ghi'],
      ['the legacy generateState format', () => 'deadbeef.1700000000000.0123456789abcdef'],
      ['signed with another secret', () => signedState({}, OTHER_SECRET)],
      ['expired', () => signedState({}, SECRET, NOW - 1000)],
      ['expiring exactly now', () => signedState({}, SECRET, NOW - 600)],
      ['a request token (another purpose)', () => signedRequest()],
      ['an assertion token (another purpose)', () => issueToken({ purpose: LOGIN_ASSERTION_PURPOSE, sub: 'twitch:1', provider: 'twitch', client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: '/', jti: 'j' }, SECRET, 60, NOW)],
      ['without a purpose', () => issueToken({ provider: 'twitch', client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: RETURN_TO }, SECRET, 600, NOW)],
      ['for another provider', () => signedState({ provider: 'discord' })],
      ['without a client', () => signedState({ client: undefined })],
      ['with a bad nonce hash', () => signedState({ nonceHash: 'nope' })],
      ['with an unsafe returnTo', () => signedState({ returnTo: '//evil.example' })],
    ];
    it.each(cases)('%s: 400 invalid_state, no code exchange', async (_n, make) => {
      const { app, twitch, log } = setup();
      const state = make();
      const res = await callback(app, 'twitch', state === undefined ? { code: 'c' } : { code: 'c', state });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_state' });
      expect(twitch.exchangeCalls).toHaveLength(0);
      expect(twitch.identityCalls).toHaveLength(0);
      expect(log.warn).toHaveBeenCalledWith('oauth.login.callback_rejected', expect.objectContaining({ reason: 'invalid_state' }));
    });

    it('rejects a bad state even when the provider reports an error, and does not redirect anywhere', async () => {
      const { app } = setup();
      const res = await callback(app, 'twitch', { error: 'access_denied', state: signedState({}, OTHER_SECRET) });
      expect(res.status).toBe(400);
      expect(res.header.location).toBeUndefined();
    });
  });

  it('rejects a state for a client that is no longer in the allowlist: 403, no code exchange', async () => {
    const { app, twitch } = setup();
    const res = await callback(app, 'twitch', { code: 'c', state: signedState({ client: 'retired-client' }) });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'client_not_allowed' });
    expect(res.header.location).toBeUndefined();
    expect(twitch.exchangeCalls).toHaveLength(0);
  });

  describe('sends a failure back to the allowlisted client as error=..., never an assertion', () => {
    const errorOf = (res: request.Response) => {
      expect(res.status).toBe(302);
      const url = location(res);
      expect(`${url.origin}${url.pathname}`).toBe(CLIENT_URL);
      expect(url.searchParams.has('assertion')).toBe(false);
      return url.searchParams.get('error');
    };

    it('when the user turns the sign-in down at the provider', async () => {
      const { app, twitch } = setup();
      const res = await callback(app, 'twitch', { error: 'access_denied', error_description: 'The user denied you access', state: signedState() });
      expect(errorOf(res)).toBe('access_denied');
      expect(twitch.exchangeCalls).toHaveLength(0);
      expect(String(res.header.location)).not.toContain('denied you');
    });

    it('when there is no code', async () => {
      const { app, twitch } = setup();
      expect(errorOf(await callback(app, 'twitch', { state: signedState() }))).toBe('login_failed');
      expect(twitch.exchangeCalls).toHaveLength(0);
    });

    it('when the code exchange fails, without passing the provider message on', async () => {
      const twitch = stubProvider('twitch', { exchangeCodeForToken: async () => { throw new Error('Token exchange failed: 400 invalid client secret-detail'); } });
      const { app, log } = setup({ providers: [twitch] });
      const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
      expect(errorOf(res)).toBe('login_failed');
      expect(String(res.header.location)).not.toContain('secret-detail');
      expect(JSON.stringify(log.warn.mock.calls)).not.toContain('secret-detail');
      expect(twitch.identityCalls).toHaveLength(0);
    });

    it('when the exchange returns no access token', async () => {
      const twitch = stubProvider('twitch', { exchangeCodeForToken: async () => ({ accessToken: '' }) });
      const { app } = setup({ providers: [twitch] });
      expect(errorOf(await callback(app, 'twitch', { code: 'c', state: signedState() }))).toBe('login_failed');
      expect(twitch.identityCalls).toHaveLength(0);
    });

    it('when the user cannot be identified', async () => {
      const twitch = stubProvider('twitch', {}, async () => { throw new Error('validate failed secret-detail'); });
      const { app, log } = setup({ providers: [twitch] });
      const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
      expect(errorOf(res)).toBe('login_failed');
      expect(JSON.stringify(log.warn.mock.calls)).not.toContain('secret-detail');
    });

    it.each([
      ['empty', ''],
      ['with a colon', 'a:b'],
      ['with a space', 'a b'],
      ['65 characters', 'x'.repeat(65)],
      ['a URL', 'https://evil.example'],
    ])('when the provider user ID is %s', async (_n, id) => {
      const twitch = stubProvider('twitch', {}, async () => ({ id, username: 'x' }));
      const { app } = setup({ providers: [twitch] });
      expect(errorOf(await callback(app, 'twitch', { code: 'c', state: signedState() }))).toBe('login_failed');
    });

    it('when the identity has no ID at all', async () => {
      const twitch = stubProvider('twitch', {}, async () => ({}) as ProviderUserIdentity);
      const { app } = setup({ providers: [twitch] });
      expect(errorOf(await callback(app, 'twitch', { code: 'c', state: signedState() }))).toBe('login_failed');
    });

    it('when the provider is no longer available', async () => {
      const { app } = setup({ providers: [stubProvider('discord')] });
      expect(errorOf(await callback(app, 'twitch', { code: 'c', state: signedState() }))).toBe('login_failed');
    });
  });

  it('keeps working for every provider id that the real adapters return (digits, longest allowed)', async () => {
    for (const id of ['91960688', '80351110224678912', 'a_b-C9', 'x'.repeat(64)]) {
      const twitch = stubProvider('twitch', {}, async () => ({ id }));
      const { app } = setup({ providers: [twitch] });
      const res = await callback(app, 'twitch', { code: 'c', state: signedState() });
      expect(verifyToken<LoginAssertionPayload>(location(res).searchParams.get('assertion')!, SECRET, NOW)?.sub).toBe(`twitch:${id}`);
    }
  });
});

describe('operator sign-in routes: ordering and logging', () => {
  it('leaves the generic routes working next to sign-in, and closes the identity "login" on them', async () => {
    const { app, store } = setup();
    expect((await (await loopbackClient(app)).get('/oauth/twitch/bot/start?mode=json').set('Accept', 'application/json')).status).toBe(200);
    const closed = await (await loopbackClient(app)).get('/oauth/twitch/login/start');
    expect(closed.status).toBe(400);
    expect(closed.body).toEqual({ error: 'reserved_identity' });
    expect(store.putAuthToken).not.toHaveBeenCalled();
  });

  it('never logs a code, a state, a request, a token or an assertion, on success or failure', async () => {
    const { app, log } = setup();
    const request1 = signedRequest();
    const state = signedState();
    const bad = signedState({}, OTHER_SECRET);
    const responses = [
      await start(app, 'twitch', request1),
      await start(app, 'twitch', 'bad-request-value'),
      await callback(app, 'twitch', { code: 'auth-code-xyz', state }),
      await callback(app, 'twitch', { code: 'auth-code-abc', state: bad }),
      await callback(app, 'twitch', { error: 'access_denied', state }),
    ];
    const assertion = location(responses[2]).searchParams.get('assertion')!;
    const logged = JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls]);
    for (const secret of [request1, state, bad, assertion, 'auth-code-xyz', 'auth-code-abc', 'bad-request-value', PROVIDER_TOKEN, SECRET]) {
      expect(logged).not.toContain(secret);
    }
    // What is logged is who and what happened.
    expect(log.info).toHaveBeenCalledWith('oauth.login.start', { provider: 'twitch', client: 'admin-ui' });
    expect(log.info).toHaveBeenCalledWith('oauth.login.success', { provider: 'twitch', sub: 'twitch:12345', client: 'admin-ui' });
  });
});
