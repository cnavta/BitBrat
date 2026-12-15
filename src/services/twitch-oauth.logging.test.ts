import { exchangeCodeForToken } from './twitch-oauth';
import { logger } from '../common/logging';
import type { IConfig } from '../types';

describe('twitch-oauth exchangeCodeForToken: what it logs (Sprint 75)', () => {
  const cfg = { port: 0, logLevel: 'debug', twitchClientId: 'cid', twitchClientSecret: 'CLIENT-SECRET-VALUE', twitchScopes: [], twitchChannels: [] } as unknown as IConfig;
  const origFetch = global.fetch;
  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
  });

  it('keeps the client secret, the code and the tokens out of every log line, at every level', async () => {
    const calls: unknown[][] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      jest.spyOn(logger, level).mockImplementation(((...args: unknown[]) => { calls.push(args); }) as any);
    }
    (global as any).fetch = jest.fn(async (url: string) => {
      if (String(url).endsWith('/oauth2/token')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'ACCESS-TOKEN-VALUE', refresh_token: 'REFRESH-TOKEN-VALUE', expires_in: 3600, scope: [] }), text: async (): Promise<string> => '' };
      }
      return { ok: true, status: 200, json: async () => ({ user_id: '1', login: 'someone' }), text: async (): Promise<string> => '' };
    });

    const token = await exchangeCodeForToken(cfg, 'AUTH-CODE-VALUE', 'https://oauth.example.test/oauth/login/twitch/callback');
    expect(token.accessToken).toBe('ACCESS-TOKEN-VALUE');
    expect(token.userId).toBe('1');

    const logged = JSON.stringify(calls);
    expect(calls.length).toBeGreaterThan(0); // the lines are still written
    for (const secret of ['CLIENT-SECRET-VALUE', 'AUTH-CODE-VALUE', 'ACCESS-TOKEN-VALUE', 'REFRESH-TOKEN-VALUE']) {
      expect(logged).not.toContain(secret);
    }
  });
});
