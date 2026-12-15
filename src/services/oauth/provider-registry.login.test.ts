import { ProviderRegistry, RESERVED_LOGIN_SEGMENT } from './provider-registry';
import type { OAuthProvider, TokenPayload } from './types';

function provider(key: string): OAuthProvider {
  return {
    key,
    displayName: key,
    async getAuthorizeUrl(): Promise<string> { return 'https://example.com/auth'; },
    async exchangeCodeForToken(): Promise<TokenPayload> { return { accessToken: 'x' }; },
  };
}

describe('ProviderRegistry reserved key (operator sign-in, Sprint 75)', () => {
  it('reserves the segment "login"', () => {
    expect(RESERVED_LOGIN_SEGMENT).toBe('login');
  });

  it.each(['login', 'LOGIN', 'Login'])('rejects the provider key %s', (key) => {
    const reg = new ProviderRegistry();
    expect(() => reg.register(provider(key))).toThrow(/reserved_provider_key/);
    expect(reg.has('login')).toBe(false);
    expect(reg.listKeys()).toEqual([]);
  });

  it('still registers other keys, including ones that merely contain "login"', () => {
    const reg = new ProviderRegistry();
    reg.register(provider('twitch'));
    reg.register(provider('loginx'));
    reg.register(provider('xlogin'));
    expect(reg.listKeys().sort()).toEqual(['loginx', 'twitch', 'xlogin']);
  });
});
