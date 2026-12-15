import express from 'express';
import { closeLoopbackServers, loopbackClient } from '../../common/__tests__/support/loopback-client';
import { mountOAuthRoutes } from './routes';
import { ProviderRegistry } from './provider-registry';
import type { OAuthProvider, TokenPayload } from './types';
import type { IConfig } from '../../types';
import type { IAuthTokenStoreV2 } from './auth-token-store';
import { generateState } from '../twitch-oauth';

const cfg: IConfig = { port: 0, logLevel: 'error', twitchScopes: [], twitchChannels: [], oauthStateSecret: 'test-secret' };

function setup() {
  const calls = { authorize: 0, exchange: 0 };
  const provider: OAuthProvider = {
    key: 'mockprov',
    displayName: 'Mock',
    async getAuthorizeUrl() { calls.authorize++; return 'https://auth.example/x'; },
    async exchangeCodeForToken(): Promise<TokenPayload> { calls.exchange++; return { accessToken: 'AT' }; },
    async refreshAccessToken(t: TokenPayload) { return t; },
  };
  const store: IAuthTokenStoreV2 = {
    getAuthToken: jest.fn(async () => null),
    putAuthToken: jest.fn(async () => undefined),
  };
  const registry = new ProviderRegistry();
  registry.register(provider);
  const app = express();
  mountOAuthRoutes(app as any, cfg, registry, '/oauth', store);
  return { app, calls, store };
}

describe('generic oauth routes: the identity "login" is reserved (Sprint 75)', () => {
  afterEach(async () => {
    await closeLoopbackServers();
  });

  it.each(['login', 'LOGIN', 'Login'])('answers 400 on all four routes for identity %s and does no work', async (identity) => {
    const { app, calls, store } = setup();
    const state = generateState(cfg);

    const responses = [
      await (await loopbackClient(app)).get(`/oauth/mockprov/${identity}/start`),
      await (await loopbackClient(app)).get(`/oauth/mockprov/${identity}/callback`).query({ code: 'c', state }),
      await (await loopbackClient(app)).post(`/oauth/mockprov/${identity}/refresh`),
      await (await loopbackClient(app)).get(`/oauth/mockprov/${identity}/status`),
    ];
    for (const res of responses) {
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'reserved_identity' });
    }
    expect(calls).toEqual({ authorize: 0, exchange: 0 });
    expect(store.putAuthToken).not.toHaveBeenCalled();
    expect(store.getAuthToken).not.toHaveBeenCalled();
  });

  it('still serves an ordinary identity', async () => {
    const { app, calls, store } = setup();
    const start = await (await loopbackClient(app)).get('/oauth/mockprov/bot/start?mode=json').set('Accept', 'application/json');
    expect(start.status).toBe(200);
    const cb = await (await loopbackClient(app)).get('/oauth/mockprov/bot/callback').query({ code: 'c', state: generateState(cfg) });
    expect(cb.status).toBe(200);
    expect(calls).toEqual({ authorize: 1, exchange: 1 });
    expect(store.putAuthToken).toHaveBeenCalledTimes(1);
    expect((await (await loopbackClient(app)).get('/oauth/mockprov/bot/status')).status).toBe(200);
    expect((await (await loopbackClient(app)).post('/oauth/mockprov/bot/refresh')).status).toBe(501);
  });

  it('does not treat "login" as special in the provider position of a different route shape', async () => {
    const { app } = setup();
    // /oauth/login/<x>/start with no login router mounted is the generic route with provider=login: unknown provider.
    const res = await (await loopbackClient(app)).get('/oauth/login/twitch/start');
    expect(res.status).toBe(404);
  });
});
