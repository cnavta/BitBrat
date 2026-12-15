import { TwitchAdapter } from './twitch-adapter';
import type { IConfig } from '../../../types';

jest.mock('../../twitch-oauth', () => ({
  exchangeCodeForToken: jest.fn(),
}));

describe('TwitchAdapter: scopes and user identity (operator sign-in, Sprint 75)', () => {
  const cfg = {
    port: 0,
    logLevel: 'error',
    twitchClientId: 'cid',
    twitchClientSecret: 'csecret',
    twitchRedirectUri: 'https://example.com/oauth/twitch/bot/callback',
    twitchScopes: ['chat:read', 'chat:edit'],
    twitchChannels: [],
  } as unknown as IConfig;
  const origFetch = global.fetch;
  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
  });

  describe('getAuthorizeUrl scopes', () => {
    it('uses a provided empty array as given: no scopes at all', async () => {
      const url = new URL(await new TwitchAdapter(cfg).getAuthorizeUrl({ identity: 'login', state: 's', scopes: [] }));
      expect(url.searchParams.get('scope')).toBe('');
    });

    it('uses a provided non-empty array as given', async () => {
      const url = new URL(await new TwitchAdapter(cfg).getAuthorizeUrl({ identity: 'bot', state: 's', scopes: ['user:read:email'] }));
      expect(url.searchParams.get('scope')).toBe('user:read:email');
    });

    it('does not touch the integration flow: no scopes argument means the configured scopes', async () => {
      const url = new URL(await new TwitchAdapter(cfg).getAuthorizeUrl({ identity: 'bot', state: 's' }));
      expect(url.searchParams.get('scope')).toBe('chat:read chat:edit');
    });

    it('does not touch the integration flow: no scopes argument and no configured scopes means the built-in defaults', async () => {
      const url = new URL(await new TwitchAdapter({ ...cfg, twitchScopes: [] } as IConfig).getAuthorizeUrl({ identity: 'bot', state: 's' }));
      const scopes = url.searchParams.get('scope')!.split(' ');
      expect(scopes).toContain('chat:read');
      expect(scopes).toContain('user:manage:whispers');
      expect(scopes).toHaveLength(12);
    });

    it('uses an explicit redirect URI over the configured one', async () => {
      const url = new URL(
        await new TwitchAdapter(cfg).getAuthorizeUrl({ identity: 'login', state: 's', scopes: [], redirectUri: 'https://oauth.example/oauth/login/twitch/callback' }),
      );
      expect(url.searchParams.get('redirect_uri')).toBe('https://oauth.example/oauth/login/twitch/callback');
    });
  });

  describe('getUserIdentity', () => {
    function mockFetch(response: { ok: boolean; status?: number; body?: unknown }) {
      const fn = jest.fn(async () => ({
        ok: response.ok,
        status: response.status ?? (response.ok ? 200 : 401),
        json: async () => response.body,
        text: async () => JSON.stringify(response.body ?? ''),
      }));
      (global as any).fetch = fn;
      return fn;
    }

    it('reads user_id and login from the validate endpoint with the user token', async () => {
      const fetchMock = mockFetch({ ok: true, body: { client_id: 'cid', login: 'castiron', user_id: '91960688', scopes: [], expires_in: 5000 } });
      const identity = await new TwitchAdapter(cfg).getUserIdentity({ accessToken: 'USER-TOKEN' });
      expect(identity).toEqual({ id: '91960688', username: 'castiron' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; method?: string }];
      expect(url).toBe('https://id.twitch.tv/oauth2/validate');
      expect(init.headers).toEqual({ Authorization: 'OAuth USER-TOKEN' });
      expect(init.method).toBeUndefined(); // GET
    });

    it('returns an id without a username when login is absent or empty', async () => {
      mockFetch({ ok: true, body: { user_id: '1' } });
      expect(await new TwitchAdapter(cfg).getUserIdentity({ accessToken: 't' })).toEqual({ id: '1', username: undefined });
      mockFetch({ ok: true, body: { user_id: '1', login: '' } });
      expect(await new TwitchAdapter(cfg).getUserIdentity({ accessToken: 't' })).toEqual({ id: '1', username: undefined });
    });

    it('fails when the endpoint refuses the token, without putting the token in the error', async () => {
      mockFetch({ ok: false, status: 401, body: { message: 'invalid access token' } });
      const err = await new TwitchAdapter(cfg).getUserIdentity({ accessToken: 'SECRET-TOKEN' }).catch((e) => e as Error);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe('twitch_identity_failed:401');
      expect((err as Error).message).not.toContain('SECRET-TOKEN');
    });

    it.each([
      ['no user_id', {}],
      ['empty user_id', { user_id: '' }],
      ['numeric user_id', { user_id: 91960688 }],
    ])('fails when the response has %s', async (_n, body) => {
      mockFetch({ ok: true, body });
      await expect(new TwitchAdapter(cfg).getUserIdentity({ accessToken: 't' })).rejects.toThrow('twitch_identity_missing_user_id');
    });

    it('fails without calling Twitch when there is no access token', async () => {
      const fetchMock = mockFetch({ ok: true, body: { user_id: '1' } });
      await expect(new TwitchAdapter(cfg).getUserIdentity({ accessToken: '' })).rejects.toThrow('twitch_identity_no_token');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
