/**
 * Operator sign-in through oauth-flow (Sprint 75, technical-architecture.md 7.3).
 *
 *   GET /oauth/login/:provider/start?request=<signed>   verify the client's request, 302 to the provider
 *   GET /oauth/login/:provider/callback?code&state      verify state, read who signed in, 302 back to the client
 *
 * oauth-flow is the identity broker; the client (admin-ui) keeps the session. The provider token is used once to
 * read the user's own ID and name, then dropped: it is never written to a token store (this router has no store)
 * and is revoked when the adapter supports it. The only thing handed back is a 60-second signed assertion, sent
 * only to a URL listed in `OPERATOR_LOGIN_CLIENTS`. Without `OPERATOR_LOGIN_SECRET` every route answers 503.
 *
 * Sign-in asks the provider for the least it can: Twitch no scopes, Discord `identify`. Nothing here logs a code,
 * a state, a token or an assertion.
 */
import { randomUUID } from 'crypto';
import { Router, type Express, type Request, type Response } from 'express';
import { logger as defaultLogger } from '../../common/logging';
import {
  LOGIN_ASSERTION_PURPOSE,
  LOGIN_ASSERTION_TTL_SECONDS,
  LOGIN_REQUEST_PURPOSE,
  LOGIN_STATE_PURPOSE,
  LOGIN_STATE_TTL_SECONDS,
  isNonceHash,
  isSafeReturnTo,
  type LoginAssertionPayload,
  type LoginRequestPayload,
  type LoginStatePayload,
} from '../../common/security/operator-login';
import { issueToken, nowSeconds, verifyToken } from '../../common/security/signed-token';
import { RESERVED_LOGIN_SEGMENT, type ProviderRegistry } from './provider-registry';
import type { OAuthProvider } from './types';

export const LOGIN_BASE_PATH = `/oauth/${RESERVED_LOGIN_SEGMENT}`;

/** Providers that can sign an operator in, and the scopes asked of each. Nothing else is requested. */
export const DEFAULT_LOGIN_SCOPES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  twitch: [],
  discord: ['identify'],
});

export interface OperatorLoginSettings {
  /** HMAC key shared with the clients. Unset: every sign-in route answers 503 `operator_login_disabled`. */
  secret?: string;
  /** Public base URL of oauth-flow; the provider redirect URI is `<base>/oauth/login/<provider>/callback`. */
  redirectBase?: string;
  /** `name=url` pairs, comma-separated. A client may start a sign-in, and is handed back, only at its listed URL. */
  clients?: string;
}

export interface OperatorLoginDeps {
  logger?: Pick<typeof defaultLogger, 'info' | 'warn'>;
  /** Epoch seconds. */
  now?: () => number;
  newJti?: () => string;
  scopes?: Readonly<Record<string, readonly string[]>>;
}

export interface ParsedLoginClients {
  clients: Map<string, string>;
  /** Entries that were dropped, by position and reason (never the URL). */
  invalid: string[];
}

const CLIENT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

function absoluteHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

/** Parse `admin-ui=https://host/auth/callback,other=https://...`. Bad entries are dropped and reported. */
export function parseLoginClients(raw: string | undefined): ParsedLoginClients {
  const clients = new Map<string, string>();
  const invalid: string[] = [];
  const entries = (raw ?? '').split(',').map((e) => e.trim()).filter((e) => e.length > 0);
  entries.forEach((entry, index) => {
    const eq = entry.indexOf('=');
    const name = eq > 0 ? entry.slice(0, eq).trim().toLowerCase() : '';
    const url = eq > 0 ? absoluteHttpUrl(entry.slice(eq + 1).trim()) : null;
    if (!CLIENT_NAME.test(name)) return void invalid.push(`entry ${index + 1}: bad client name`);
    if (!url) return void invalid.push(`entry ${index + 1}: URL must be absolute http(s) without credentials or fragment`);
    clients.set(name, url.toString());
  });
  return { clients, invalid };
}

const SUB_PART = /^[A-Za-z0-9_-]{1,64}$/;

function cleanUsername(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : undefined;
}

function queryString(req: Request, name: string): string | undefined {
  const value = (req.query as Record<string, unknown>)[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

type LoginMode =
  | { ok: false; error: 'operator_login_disabled' | 'operator_login_misconfigured' }
  | { ok: true; secret: string; redirectBase: string; clients: Map<string, string> };

function resolveMode(settings: OperatorLoginSettings, log: NonNullable<OperatorLoginDeps['logger']>): LoginMode {
  const secret = settings.secret?.trim();
  if (!secret) return { ok: false, error: 'operator_login_disabled' };

  const missing: string[] = [];
  const base = settings.redirectBase ? absoluteHttpUrl(settings.redirectBase.trim()) : null;
  if (!base) missing.push('OPERATOR_LOGIN_REDIRECT_BASE');
  const { clients, invalid } = parseLoginClients(settings.clients);
  if (invalid.length > 0) log.warn('oauth.login.clients_invalid', { setting: 'OPERATOR_LOGIN_CLIENTS', problems: invalid });
  if (clients.size === 0) missing.push('OPERATOR_LOGIN_CLIENTS');
  if (missing.length > 0 || !base) {
    log.warn('oauth.login.misconfigured', { missing });
    return { ok: false, error: 'operator_login_misconfigured' };
  }
  return { ok: true, secret, redirectBase: base.toString().replace(/\/+$/, ''), clients };
}

export function createOperatorLoginRouter(registry: ProviderRegistry, settings: OperatorLoginSettings, deps: OperatorLoginDeps = {}): Router {
  const log = deps.logger ?? defaultLogger;
  const now = deps.now ?? nowSeconds;
  const newJti = deps.newJti ?? randomUUID;
  const scopesByProvider = deps.scopes ?? DEFAULT_LOGIN_SCOPES;
  const mode = resolveMode(settings, log);
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  /** Answers 503 when sign-in is off; otherwise hands the resolved settings to the route. */
  const guarded = (handler: (req: Request, res: Response, active: Extract<LoginMode, { ok: true }>) => Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      if (!mode.ok) {
        res.status(503).json({ error: mode.error });
        return;
      }
      try {
        await handler(req, res, mode);
      } catch (err) {
        // Never echo the error: it can carry provider response text.
        log.warn('oauth.login.error', { provider: String(req.params.provider || '').toLowerCase(), error: err instanceof Error ? err.name : 'error' });
        if (!res.headersSent) res.status(500).json({ error: 'login_failed' });
      }
    };

  /** Revoke the provider token when the adapter can; a failure is ignored. */
  async function revoke(provider: OAuthProvider, token: Parameters<NonNullable<OAuthProvider['revokeToken']>>[0]): Promise<void> {
    if (typeof provider.revokeToken !== 'function') return;
    try {
      await provider.revokeToken(token);
    } catch {
      /* ignored on purpose */
    }
  }

  function providerFor(key: string): OAuthProvider | null {
    if (!Object.prototype.hasOwnProperty.call(scopesByProvider, key)) return null;
    if (!registry.has(key)) return null;
    const provider = registry.resolve(key);
    return typeof provider.getUserIdentity === 'function' ? provider : null;
  }

  router.get('/:provider/start', guarded(async (req, res, active) => {
    const providerKey = String(req.params.provider || '').toLowerCase();
    const raw = queryString(req, 'request');
    const request = raw ? verifyToken<LoginRequestPayload>(raw, active.secret, now()) : null;
    if (
      !request ||
      request.purpose !== LOGIN_REQUEST_PURPOSE ||
      typeof request.client !== 'string' ||
      !isNonceHash(request.nonceHash) ||
      !isSafeReturnTo(request.returnTo)
    ) {
      log.warn('oauth.login.start_rejected', { provider: providerKey, reason: 'invalid_request' });
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    if (!active.clients.has(request.client)) {
      log.warn('oauth.login.start_rejected', { provider: providerKey, reason: 'client_not_allowed', client: request.client.slice(0, 32) });
      res.status(403).json({ error: 'client_not_allowed' });
      return;
    }
    const provider = providerFor(providerKey);
    if (!provider) {
      res.status(404).json({ error: 'unknown_provider' });
      return;
    }

    const state = issueToken(
      { purpose: LOGIN_STATE_PURPOSE, provider: providerKey, client: request.client, nonceHash: request.nonceHash, returnTo: request.returnTo },
      active.secret,
      LOGIN_STATE_TTL_SECONDS,
      now(),
    );
    const url = await provider.getAuthorizeUrl({
      identity: RESERVED_LOGIN_SEGMENT,
      state,
      mode: 'redirect',
      scopes: [...scopesByProvider[providerKey]],
      redirectUri: `${active.redirectBase}${LOGIN_BASE_PATH}/${providerKey}/callback`,
    });
    log.info('oauth.login.start', { provider: providerKey, client: request.client });
    res.redirect(302, url);
  }));

  router.get('/:provider/callback', guarded(async (req, res, active) => {
    const providerKey = String(req.params.provider || '').toLowerCase();
    const rawState = queryString(req, 'state');
    const state = rawState ? verifyToken<LoginStatePayload>(rawState, active.secret, now()) : null;
    if (
      !state ||
      state.purpose !== LOGIN_STATE_PURPOSE ||
      state.provider !== providerKey ||
      typeof state.client !== 'string' ||
      !isNonceHash(state.nonceHash) ||
      !isSafeReturnTo(state.returnTo)
    ) {
      log.warn('oauth.login.callback_rejected', { provider: providerKey, reason: 'invalid_state' });
      res.status(400).json({ error: 'invalid_state' });
      return;
    }
    const clientUrl = active.clients.get(state.client);
    if (!clientUrl) {
      log.warn('oauth.login.callback_rejected', { provider: providerKey, reason: 'client_not_allowed', client: state.client.slice(0, 32) });
      res.status(403).json({ error: 'client_not_allowed' });
      return;
    }

    // From here the state is ours and the client is known: a failure goes back to the client as `error=...`.
    const back = (params: Record<string, string>): void => {
      const target = new URL(clientUrl);
      for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
      res.redirect(302, target.toString());
    };
    const fail = (reason: string, error: 'access_denied' | 'login_failed'): void => {
      log.warn('oauth.login.failed', { provider: providerKey, client: state.client, reason });
      back({ error });
    };

    if (queryString(req, 'error')) return fail('provider_error', 'access_denied');
    const code = queryString(req, 'code');
    if (!code) return fail('missing_code', 'login_failed');
    const provider = providerFor(providerKey);
    if (!provider) return fail('unknown_provider', 'login_failed');

    let identity: { id: string; username?: string };
    const redirectUri = `${active.redirectBase}${LOGIN_BASE_PATH}/${providerKey}/callback`;
    const token = await provider
      .exchangeCodeForToken({ code, redirectUri, identity: RESERVED_LOGIN_SEGMENT })
      .catch(() => null);
    if (!token || !token.accessToken) return fail('exchange_failed', 'login_failed');
    try {
      identity = await provider.getUserIdentity!(token);
    } catch {
      await revoke(provider, token);
      return fail('identity_failed', 'login_failed');
    }
    // The token has done its one job. It is dropped here whatever happens next.
    await revoke(provider, token);

    if (!identity || typeof identity.id !== 'string' || !SUB_PART.test(identity.id)) return fail('identity_invalid', 'login_failed');
    const username = cleanUsername(identity.username);
    const assertion = issueToken(
      {
        purpose: LOGIN_ASSERTION_PURPOSE,
        sub: `${providerKey}:${identity.id}`,
        provider: providerKey,
        ...(username !== undefined && { username }),
        client: state.client,
        nonceHash: state.nonceHash,
        returnTo: state.returnTo,
        jti: newJti(),
      } satisfies Omit<LoginAssertionPayload, 'iat' | 'exp'>,
      active.secret,
      LOGIN_ASSERTION_TTL_SECONDS,
      now(),
    );
    log.info('oauth.login.success', { provider: providerKey, sub: `${providerKey}:${identity.id}`, client: state.client });
    back({ assertion });
  }));

  return router;
}

/** Mount sign-in at `/oauth/login`. Call this before the legacy and generic routes (see oauth-service.ts). */
export function mountOperatorLoginRoutes(app: Express, registry: ProviderRegistry, settings: OperatorLoginSettings, deps: OperatorLoginDeps = {}): void {
  app.use(LOGIN_BASE_PATH, createOperatorLoginRouter(registry, settings, deps));
}
