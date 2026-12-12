import { DiscordAdapter } from './discord-adapter';
import type { IConfig } from '../../../types';

describe('DiscordAdapter: scopes and user identity (operator sign-in, Sprint 75)', () => {
  const cfg = {
    port: 0,
    logLevel: 'error',
    discordClientId: 'dcid',
    discordClientSecret: 'dcsecret',
    discordRedirectUri: 'https://example.com/oauth/discord/bot/callback',
    discordOauthScopes: ['bot'],
    discordOauthPermissions: 12345,
  } as unknown as IConfig;
  const origFetch = global.fetch;
  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
  });

  describe('getAuthorizeUrl for sign-in', () => {
    it('asks for identify only: no bot scope and no permissions parameter', async () => {
      const url = new URL(
        await new DiscordAdapter(cfg).getAuthorizeUrl({
          identity: 'login',
          state: 's',
          scopes: ['identify'],
          redirectUri: 'https://oauth.example/oauth/login/discord/callback',
        }),
      );
      expect(url.searchParams.get('scope')).toBe('identify');
      expect(url.searchParams.has('permissions')).toBe(false);
      expect(url.searchParams.get('redirect_uri')).toBe('https://oauth.example/oauth/login/discord/callback');
      expect(url.searchParams.get('state')).toBe('s');
    });

    it('does not change the scopes array it is given', async () => {
      const given = ['guilds'];
      const url = new URL(await new DiscordAdapter(cfg).getAuthorizeUrl({ identity: 'x', state: 's', scopes: given }));
      expect(url.searchParams.get('scope')).toBe('guilds identify');
      expect(given).toEqual(['guilds']);
    });

    it('does not change the configured scopes', async () => {
      const own = { ...cfg, discordOauthScopes: ['bot'] } as IConfig;
      await new DiscordAdapter(own).getAuthorizeUrl({ identity: 'bot', state: 's' });
      expect(own.discordOauthScopes).toEqual(['bot']);
    });

    it('does not touch the integration flow: configured scopes keep the bot permissions', async () => {
      const url = new URL(await new DiscordAdapter(cfg).getAuthorizeUrl({ identity: 'bot', state: 's' }));
      expect(url.searchParams.get('scope')).toBe('bot identify');
      expect(url.searchParams.get('permissions')).toBe('12345');
    });
  });

  describe('getUserIdentity', () => {
    function mockFetch(response: { ok: boolean; status?: number; body?: unknown }) {
      const fn = jest.fn(async () => ({
        ok: response.ok,
        status: response.status ?? (response.ok ? 200 : 401),
        json: async () => response.body,
        text: async () => '',
      }));
      (global as any).fetch = fn;
      return fn;
    }

    it('reads id and username from /users/@me with the user token as a Bearer', async () => {
      const fetchMock = mockFetch({ ok: true, body: { id: '80351110224678912', username: 'nelly', discriminator: '0', avatar: null } });
      const identity = await new DiscordAdapter(cfg).getUserIdentity({ accessToken: 'USER-TOKEN' });
      expect(identity).toEqual({ id: '80351110224678912', username: 'nelly' });
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; method?: string }];
      expect(url).toBe('https://discord.com/api/v10/users/@me');
      expect(init.headers).toEqual({ Authorization: 'Bearer USER-TOKEN' });
      expect(init.method).toBeUndefined(); // GET
    });

    it('returns an id without a username when username is absent', async () => {
      mockFetch({ ok: true, body: { id: '1' } });
      expect(await new DiscordAdapter(cfg).getUserIdentity({ accessToken: 't' })).toEqual({ id: '1', username: undefined });
    });

    it('fails when Discord refuses the token, without putting the token in the error', async () => {
      mockFetch({ ok: false, status: 401, body: {} });
      const err = await new DiscordAdapter(cfg).getUserIdentity({ accessToken: 'SECRET-TOKEN' }).catch((e) => e as Error);
      expect((err as Error).message).toBe('discord_identity_failed:401');
      expect((err as Error).message).not.toContain('SECRET-TOKEN');
    });

    it.each([
      ['no id', {}],
      ['empty id', { id: '' }],
      ['numeric id', { id: 80351110224678912 }],
    ])('fails when the response has %s', async (_n, body) => {
      mockFetch({ ok: true, body });
      await expect(new DiscordAdapter(cfg).getUserIdentity({ accessToken: 't' })).rejects.toThrow('discord_identity_missing_id');
    });

    it('fails without calling Discord when there is no access token', async () => {
      const fetchMock = mockFetch({ ok: true, body: { id: '1' } });
      await expect(new DiscordAdapter(cfg).getUserIdentity({ accessToken: '' })).rejects.toThrow('discord_identity_no_token');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
