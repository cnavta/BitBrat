import { OAuthProvider } from './types';

/**
 * Path segment reserved for operator sign-in (`/oauth/login/<provider>/...`, Sprint 75). It is not a provider
 * key and not an identity, so a sign-in can never be mistaken for the `<provider>:<identity>` token record.
 */
export const RESERVED_LOGIN_SEGMENT = 'login';

export class ProviderRegistry {
  private providers = new Map<string, OAuthProvider>();

  register(provider: OAuthProvider): void {
    const key = provider.key.toLowerCase();
    if (key === RESERVED_LOGIN_SEGMENT) throw new Error(`reserved_provider_key:${provider.key}`);
    this.providers.set(key, provider);
  }

  resolve(key: string): OAuthProvider {
    const k = (key || '').toLowerCase();
    const p = this.providers.get(k);
    if (!p) throw new Error(`unknown_provider:${key}`);
    return p;
  }

  has(key: string): boolean {
    return this.providers.has((key || '').toLowerCase());
  }

  listKeys(): string[] {
    return Array.from(this.providers.keys());
  }
}
