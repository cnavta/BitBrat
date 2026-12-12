import type { OAuthProvider, ProviderUserIdentity, TokenPayload } from '../types';
import type { IConfig } from '../../../types';

function interpolateEnv(str: string): string {
  if (!str) return str;
  return str.replace(/\$\{([A-Z0-9_]+)(?::-(.*?))?\}/gi, (_m, varName: string, defVal?: string) => {
    const v = process.env[varName];
    if (v == null || v === '') return defVal ?? '';
    return String(v);
  });
}

function resolveLbBaseUrl(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Bit } = require('../../../common/base-server');
    const arch: any = Bit.loadArchitectureYaml?.();
    const domainRaw: string | undefined = arch?.infrastructure?.resources?.['main-load-balancer']?.routing?.default_domain;
    if (domainRaw && typeof domainRaw === 'string') {
      const domain = interpolateEnv(domainRaw);
      if (domain && domain.includes('localhost')) {
        return `http://${domain}`;
      } else if (domain) return `https://${domain}`;
    }
  } catch {}
  return null;
}

export class DiscordAdapter implements OAuthProvider {
  readonly key = 'discord';
  readonly displayName = 'Discord';

  constructor(private readonly cfg: IConfig) {}

  private computeRedirectUri(identity: string): string {
    if (this.cfg.discordRedirectUri) return this.cfg.discordRedirectUri;
    const lb = resolveLbBaseUrl();
    if (lb) return `${lb}/oauth/discord/${identity}/callback`;
    throw new Error('discord_redirect_uri_unresolved');
  }

  async getAuthorizeUrl(params: { identity: string; state: string; mode?: 'json' | 'redirect'; scopes?: string[]; redirectUri?: string }): Promise<string> {
    const { identity, state } = params;
    if (!this.cfg.discordClientId) throw new Error('Missing DISCORD_CLIENT_ID');
    const redirectUri = params.redirectUri || this.computeRedirectUri(identity);
    // Include 'identify' scope if not present
    // Copied: adding 'identify' below must not change the caller's (or the config's) array.
    const rawScopes = [...(params.scopes && params.scopes.length ? params.scopes : (this.cfg.discordOauthScopes && this.cfg.discordOauthScopes.length ? this.cfg.discordOauthScopes : ['bot', 'applications.commands']))];
    if (!rawScopes.includes('identify')) rawScopes.push('identify');
    const scopes = rawScopes.join(' ');
    const permissions = this.cfg.discordOauthPermissions || 379968; // Default: view channels, send messages, read history, embed links, attach files, add reactions, use external emojis
    const qs = new URLSearchParams({
      client_id: this.cfg.discordClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes,
      state,
    });
    // Add permissions only if 'bot' scope is present
    if (scopes.includes('bot')) {
      qs.set('permissions', String(permissions));
    }
    return `https://discord.com/oauth2/authorize?${qs.toString()}`;
  }

  async exchangeCodeForToken(params: { code: string; redirectUri: string; identity: string }): Promise<any> {
    const { code, identity } = params;
    if (!this.cfg.discordClientId || !this.cfg.discordClientSecret) {
      throw new Error('Missing DISCORD_CLIENT_ID or DISCORD_CLIENT_SECRET');
    }
    const redirectUri = params.redirectUri || this.computeRedirectUri(identity);

    const body = new URLSearchParams({
      client_id: this.cfg.discordClientId,
      client_secret: this.cfg.discordClientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });

    const resp = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`discord_token_exchange_failed:${resp.status}:${text}`);
    }

    const json = (await resp.json()) as any;
    const expiresAt = json.expires_in ? new Date(Date.now() + json.expires_in * 1000).toISOString() : undefined;

    // Discord returns a Bot Token in the "token" field or "bot.token" if the "bot" scope is requested.
    // This token is what's needed for discord.js login, while "access_token" is the OAuth bearer token.
    const accessToken = json.bot?.token || json.token || json.access_token;

    return {
      accessToken,
      refreshToken: json.refresh_token,
      expiresAt,
      scope: json.scope ? json.scope.split(' ') : [],
      tokenType: 'oauth',
      metadata: {
        guildId: json.guild?.id,
        permissions: json.guild?.permissions || json.permissions,
      },
    };
  }

  /** The signed-in user's own account (`id`, `username`), read with the user's access token (scope `identify`). */
  async getUserIdentity(token: TokenPayload): Promise<ProviderUserIdentity> {
    if (!token?.accessToken) throw new Error('discord_identity_no_token');
    const resp = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${token.accessToken}` },
    });
    if (!resp.ok) throw new Error(`discord_identity_failed:${resp.status}`);
    const body = (await resp.json()) as Record<string, unknown>;
    const id = body?.id;
    if (typeof id !== 'string' || id.length === 0) throw new Error('discord_identity_missing_id');
    const username = body.username;
    return { id, username: typeof username === 'string' && username.length > 0 ? username : undefined };
  }
}

export default DiscordAdapter;
