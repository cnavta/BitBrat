/**
 * Operator sign-in through the real oauth-flow app (Sprint 75, BL-030): real Twitch and Discord adapters, the
 * provider's HTTP endpoints mocked at `fetch`, and spies on every token store the service can write to.
 */
import { closeLoopbackServers, loopbackClient } from '../common/__tests__/support/loopback-client';
import type { IConfig, ITokenStore, TwitchTokenData } from '../types';
import {
  LOGIN_REQUEST_PURPOSE,
  nonceHashOf,
  type LoginAssertionPayload,
  type LoginStatePayload,
} from '../common/security/operator-login';
import { issueToken, nowSeconds, verifyToken } from '../common/security/signed-token';

const authStore = { getAuthToken: jest.fn(async () => null), putAuthToken: jest.fn(async () => undefined) };
jest.mock('../services/oauth/auth-token-store', () => ({
  ...jest.requireActual('../services/oauth/auth-token-store'),
  createAuthTokenStore: () => authStore,
}));

import { createApp } from './oauth-service';

class MemoryTokenStore implements ITokenStore {
  public value: TwitchTokenData | null = null;
  public writes = 0;
  async getToken(): Promise<TwitchTokenData | null> { return this.value; }
  async setToken(token: TwitchTokenData): Promise<void> { this.writes++; this.value = token; }
}

const SECRET = 'app-level-login-secret';
const BASE = 'http://staging.example.test:3001';
const CLIENT_URL = 'http://staging.example.test:3020/auth/callback';
const NONCE_HASH = nonceHashOf('nonce');
const RETURN_TO = '/tools/compare?a=root';

const baseConfig: Partial<IConfig> = {
  twitchClientId: 'twitch-client',
  twitchClientSecret: 'twitch-secret',
  discordClientId: 'discord-client',
  discordClientSecret: 'discord-secret',
  discordOauthScopes: ['bot'],
  oauthStateSecret: 'state-secret',
  twitchScopes: ['chat:read', 'chat:edit'],
} as any;

const loginConfig: Partial<IConfig> = {
  ...baseConfig,
  operatorLoginSecret: SECRET,
  operatorLoginRedirectBase: BASE,
  operatorLoginClients: `admin-ui=${CLIENT_URL}`,
};

function signedRequest(): string {
  return issueToken({ purpose: LOGIN_REQUEST_PURPOSE, client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: RETURN_TO }, SECRET, 600);
}

function json(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as any;
}

describe('oauth-service operator sign-in', () => {
  const origFetch = global.fetch;
  let fetchMock: jest.Mock;
  let botStore: MemoryTokenStore;
  let broadcasterStore: MemoryTokenStore;

  beforeEach(() => {
    delete process.env.MCP_AUTH_TOKEN;
    botStore = new MemoryTokenStore();
    broadcasterStore = new MemoryTokenStore();
    authStore.getAuthToken.mockClear();
    authStore.putAuthToken.mockClear();
    fetchMock = jest.fn(async (url: string) => {
      const u = String(url);
      if (u === 'https://id.twitch.tv/oauth2/token') return json({ access_token: 'twitch-user-token', refresh_token: 'r', expires_in: 14400, scope: [] });
      if (u === 'https://id.twitch.tv/oauth2/validate') return json({ client_id: 'twitch-client', login: 'castiron', user_id: '91960688', scopes: [], expires_in: 14000 });
      if (u === 'https://discord.com/api/v10/oauth2/token') return json({ access_token: 'discord-user-token', token_type: 'Bearer', expires_in: 604800, refresh_token: 'r', scope: 'identify' });
      if (u === 'https://discord.com/api/v10/users/@me') return json({ id: '80351110224678912', username: 'nelly' });
      throw new Error(`Unexpected fetch call: ${u}`);
    });
    (global as any).fetch = fetchMock;
  });
  afterEach(async () => {
    (global as any).fetch = origFetch;
    await closeLoopbackServers();
  });

  const noTokenWritten = () => {
    expect(botStore.writes).toBe(0);
    expect(broadcasterStore.writes).toBe(0);
    expect(authStore.putAuthToken).not.toHaveBeenCalled();
  };

  it('answers 503 operator_login_disabled on both routes when no secret is set, and is mounted ahead of the generic routes', async () => {
    const app = createApp({ botStore, broadcasterStore, config: baseConfig });
    const s = await (await loopbackClient(app)).get('/oauth/login/twitch/start').query({ request: signedRequest() });
    const c = await (await loopbackClient(app)).get('/oauth/login/twitch/callback').query({ code: 'c', state: 'x' });
    for (const res of [s, c]) {
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: 'operator_login_disabled' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts a Twitch sign-in: no scopes, the sign-in redirect URI, and a state only the secret holder can read', async () => {
    const app = createApp({ botStore, broadcasterStore, config: loginConfig });
    const res = await (await loopbackClient(app)).get('/oauth/login/twitch/start').query({ request: signedRequest() });
    expect(res.status).toBe(302);
    const url = new URL(String(res.header.location));
    expect(`${url.origin}${url.pathname}`).toBe('https://id.twitch.tv/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe('twitch-client');
    expect(url.searchParams.get('redirect_uri')).toBe(`${BASE}/oauth/login/twitch/callback`);
    expect(url.searchParams.get('scope')).toBe(''); // not the configured chat scopes
    expect(url.searchParams.get('response_type')).toBe('code');
    const state = verifyToken<LoginStatePayload>(url.searchParams.get('state')!, SECRET);
    expect(state).toMatchObject({ purpose: 'login', provider: 'twitch', client: 'admin-ui', nonceHash: NONCE_HASH, returnTo: RETURN_TO });
    noTokenWritten();
  });

  it('completes a Twitch sign-in: reads the user, hands back an assertion, writes no token anywhere', async () => {
    const app = createApp({ botStore, broadcasterStore, config: loginConfig });
    const started = await (await loopbackClient(app)).get('/oauth/login/twitch/start').query({ request: signedRequest() });
    const state = new URL(String(started.header.location)).searchParams.get('state')!;

    const res = await (await loopbackClient(app)).get('/oauth/login/twitch/callback').query({ code: 'the-code', state });
    expect(res.status).toBe(302);
    const target = new URL(String(res.header.location));
    expect(`${target.origin}${target.pathname}`).toBe(CLIENT_URL);
    const assertion = verifyToken<LoginAssertionPayload>(target.searchParams.get('assertion')!, SECRET)!;
    expect(assertion).toMatchObject({
      purpose: 'login-assertion',
      sub: 'twitch:91960688',
      provider: 'twitch',
      username: 'castiron',
      client: 'admin-ui',
      nonceHash: NONCE_HASH,
      returnTo: RETURN_TO,
    });
    expect(assertion.exp - assertion.iat).toBe(60);
    expect(assertion.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(assertion.exp).toBeGreaterThan(nowSeconds());

    const exchange = fetchMock.mock.calls.find(([u]) => u === 'https://id.twitch.tv/oauth2/token')!;
    expect(String((exchange[1] as any).body)).toContain(`redirect_uri=${encodeURIComponent(`${BASE}/oauth/login/twitch/callback`)}`);
    expect(String((exchange[1] as any).body)).toContain('code=the-code');
    const validations = fetchMock.mock.calls.filter(([u]) => u === 'https://id.twitch.tv/oauth2/validate');
    expect(validations.length).toBeGreaterThanOrEqual(1); // the adapter's own and ours
    expect(String(res.header.location)).not.toContain('twitch-user-token');
    noTokenWritten();
  });

  it('completes a Discord sign-in: identify only, no bot permissions, who is read from /users/@me', async () => {
    const app = createApp({ botStore, broadcasterStore, config: loginConfig });
    const started = await (await loopbackClient(app)).get('/oauth/login/discord/start').query({ request: signedRequest() });
    expect(started.status).toBe(302);
    const url = new URL(String(started.header.location));
    expect(`${url.origin}${url.pathname}`).toBe('https://discord.com/oauth2/authorize');
    expect(url.searchParams.get('scope')).toBe('identify'); // not the configured 'bot'
    expect(url.searchParams.has('permissions')).toBe(false);
    expect(url.searchParams.get('redirect_uri')).toBe(`${BASE}/oauth/login/discord/callback`);

    const res = await (await loopbackClient(app)).get('/oauth/login/discord/callback').query({ code: 'dcode', state: url.searchParams.get('state')! });
    expect(res.status).toBe(302);
    const assertion = verifyToken<LoginAssertionPayload>(new URL(String(res.header.location)).searchParams.get('assertion')!, SECRET)!;
    expect(assertion).toMatchObject({ sub: 'discord:80351110224678912', provider: 'discord', username: 'nelly' });
    const me = fetchMock.mock.calls.find(([u]) => u === 'https://discord.com/api/v10/users/@me')!;
    expect((me[1] as any).headers).toEqual({ Authorization: 'Bearer discord-user-token' });
    noTokenWritten();
  });

  it('sends a failed sign-in back to the client without an assertion', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url) === 'https://id.twitch.tv/oauth2/token') return { ok: false, status: 400, text: async () => 'invalid code', json: async () => ({}) } as any;
      throw new Error(`Unexpected fetch call: ${url}`);
    });
    const app = createApp({ botStore, broadcasterStore, config: loginConfig });
    const started = await (await loopbackClient(app)).get('/oauth/login/twitch/start').query({ request: signedRequest() });
    const state = new URL(String(started.header.location)).searchParams.get('state')!;
    const res = await (await loopbackClient(app)).get('/oauth/login/twitch/callback').query({ code: 'bad', state });
    expect(res.status).toBe(302);
    const target = new URL(String(res.header.location));
    expect(target.searchParams.get('error')).toBe('login_failed');
    expect(target.searchParams.has('assertion')).toBe(false);
    noTokenWritten();
  });

  it('does not accept the legacy integration state at the sign-in callback', async () => {
    const { generateState } = require('../services/twitch-oauth');
    const app = createApp({ botStore, broadcasterStore, config: loginConfig });
    const res = await (await loopbackClient(app)).get('/oauth/login/twitch/callback').query({ code: 'c', state: generateState({ oauthStateSecret: 'state-secret' }) });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the integration flow as it was: configured scopes on the generic start, "login" closed as an identity', async () => {
    const app = createApp({ botStore, broadcasterStore, config: loginConfig });
    const start = await (await loopbackClient(app)).get('/oauth/twitch/bot/start').set('Accept', 'application/json').query({ mode: 'json' }).set('x-forwarded-proto', 'https').set('x-forwarded-host', 'example.com');
    expect(start.status).toBe(200);
    expect(new URL(start.body.url).searchParams.get('scope')).toBe('chat:read chat:edit');
    const closed = await (await loopbackClient(app)).get('/oauth/twitch/login/start');
    expect(closed.status).toBe(400);
    expect(closed.body).toEqual({ error: 'reserved_identity' });
    expect((await (await loopbackClient(app)).get('/oauth/twitch/login/status')).status).toBe(400);
  });
});
