/**
 * OAuth sign-in, the admin-ui half (Sprint 75, technical-architecture.md 7.3 and 7.6). oauth-flow is the identity
 * broker (src/services/oauth/login-routes.ts); admin-ui keeps the session.
 *
 *  GET /auth/login/:provider?return_to=/path   sets the nonce cookie, 302 to oauth-flow with a signed request
 *  GET /auth/callback?assertion=...            verifies the assertion, sets the session cookie, 302 to returnTo
 *  GET /auth/callback?error=...                back from a failed or cancelled sign-in: 302 to /login?error=...
 *
 * The assertion is the only credential that ever appears in a URL. It lives 60 seconds, is bound to the browser that
 * started the sign-in (the nonce cookie) and is accepted once (`jti`). Any problem with it sends the visitor to
 * `/login?error=invalid_login` and logs only the reason. Nothing here logs an assertion, a nonce or a cookie.
 */
import { timingSafeEqual } from 'crypto';
import type { Express, Request, Response } from 'express';
import type { Logger } from '../../../common/logging';
import {
  LOGIN_ASSERTION_PURPOSE,
  LOGIN_REQUEST_PURPOSE,
  LOGIN_REQUEST_TTL_SECONDS,
  isNonceHash,
  isSafeReturnTo,
  nonceHashOf,
  type LoginAssertionPayload,
} from '../../../common/security/operator-login';
import { issueToken, verifyToken } from '../../../common/security/signed-token';
import type { AdminUiSettings, LoginProvider } from '../config';
import { sendError } from '../http/errors';
import type { JtiStore } from './jti-store';
import { clearedLoginNonceCookie, loginNonceCookie, newLoginNonce, readLoginNonce } from './login-nonce';
import { sessionCookie } from './session';

/** The name admin-ui is known by in oauth-flow's `OPERATOR_LOGIN_CLIENTS` (`admin-ui=<public URL>/auth/callback`). */
export const ADMIN_UI_LOGIN_CLIENT = 'admin-ui';

/** What oauth-flow may send back as `?error=`; anything else is shown as `login_failed`. */
const PROVIDER_ERRORS: readonly string[] = ['access_denied', 'login_failed'];
const INVALID_LOGIN = 'invalid_login';

/** True when both halves of OAuth sign-in are set (see `buildSession`, which lists the providers on the same rule). */
export function oauthSignInEnabled(settings: AdminUiSettings): settings is AdminUiSettings & { operatorLoginSecret: string; oauthFlowPublicUrl: string } {
  return !!(settings.operatorLoginSecret && settings.oauthFlowPublicUrl);
}

/**
 * Where to go after signing in, from `?return_to=`: a same-origin path of the web application. Anything else, and
 * the pages that would loop back into sign-in or are not pages at all, becomes `/`.
 */
export function loginReturnTo(raw: unknown): string {
  if (typeof raw !== 'string' || !isSafeReturnTo(raw)) return '/';
  const pathname = new URL(raw, 'http://return-to.invalid').pathname;
  for (const prefix of ['/login', '/auth', '/api']) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return '/';
  }
  return raw;
}

function cleanUsername(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : undefined;
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function mountOAuthLoginRoutes(app: Express, deps: { settings: AdminUiSettings; logger: Logger; jtis: JtiStore }): void {
  const { settings, logger, jtis } = deps;

  app.get('/auth/login/:provider', (req: Request, res: Response) => {
    const provider = String(req.params.provider || '').toLowerCase();
    if (!oauthSignInEnabled(settings) || !(settings.loginProviders as string[]).includes(provider)) {
      return sendError(res, 'not_found', 'No such sign-in method');
    }
    const nonce = newLoginNonce();
    const request = issueToken(
      { purpose: LOGIN_REQUEST_PURPOSE, client: ADMIN_UI_LOGIN_CLIENT, nonceHash: nonceHashOf(nonce), returnTo: loginReturnTo(req.query.return_to) },
      settings.operatorLoginSecret,
      LOGIN_REQUEST_TTL_SECONDS,
    );
    const target = new URL(`${settings.oauthFlowPublicUrl}/oauth/login/${provider}/start`);
    target.searchParams.set('request', request);
    res.setHeader('Set-Cookie', loginNonceCookie(req, nonce));
    logger.info('admin_ui.auth.login_started', { provider });
    return res.redirect(302, target.toString());
  });

  app.get('/auth/callback', (req: Request, res: Response) => {
    if (!oauthSignInEnabled(settings)) return sendError(res, 'not_found', 'No such sign-in method');
    // The page the visitor lands on after the redirect must not pass the assertion URL on as a referrer.
    res.setHeader('Referrer-Policy', 'no-referrer');

    const back = (error: string): void => {
      res.setHeader('Set-Cookie', clearedLoginNonceCookie(req));
      res.redirect(302, `/login?error=${error}`);
    };
    const reject = (reason: string): void => {
      logger.warn('admin_ui.auth.login_rejected', { reason });
      back(INVALID_LOGIN);
    };

    const providerError = req.query.error;
    if (typeof providerError === 'string' && providerError.length > 0) {
      const known = PROVIDER_ERRORS.includes(providerError) ? providerError : 'login_failed';
      logger.info('admin_ui.auth.login_failed', { reason: known });
      return back(known);
    }

    const raw = req.query.assertion;
    if (typeof raw !== 'string' || raw.length === 0) return reject('no_assertion');
    const assertion = verifyToken<Partial<LoginAssertionPayload>>(raw, settings.operatorLoginSecret);
    if (!assertion) return reject('invalid_assertion'); // not signed by oauth-flow, malformed, or expired
    if (assertion.purpose !== LOGIN_ASSERTION_PURPOSE) return reject('wrong_purpose');
    if (assertion.client !== ADMIN_UI_LOGIN_CLIENT) return reject('wrong_client');

    const provider = assertion.provider;
    if (typeof provider !== 'string' || !(settings.loginProviders as string[]).includes(provider)) return reject('provider_not_enabled');
    const sub = assertion.sub;
    if (typeof sub !== 'string' || !new RegExp(`^${provider}:[A-Za-z0-9_-]{1,64}$`).test(sub)) return reject('bad_subject');
    if (!isNonceHash(assertion.nonceHash)) return reject('bad_nonce_hash');
    if (!isSafeReturnTo(assertion.returnTo)) return reject('bad_return_to');
    const jti = assertion.jti;
    if (typeof jti !== 'string' || jti.length === 0 || jti.length > 100 || typeof assertion.exp !== 'number') return reject('bad_jti');

    // Bound to this browser. Checked before the jti is spent, so someone holding a stolen assertion cannot burn it.
    const nonce = readLoginNonce(req);
    if (!nonce) return reject('no_nonce_cookie');
    if (!sameHash(nonceHashOf(nonce), assertion.nonceHash)) return reject('nonce_mismatch');
    if (!jtis.consume(jti, assertion.exp)) return reject('replayed');

    const method = `oauth:${provider as LoginProvider}` as const;
    res.setHeader('Set-Cookie', [
      sessionCookie(req, settings.sessionSecret, settings.sessionTtlHours, { uid: sub, method, displayName: cleanUsername(assertion.username) }),
      clearedLoginNonceCookie(req),
    ]);
    logger.info('admin_ui.auth.login', { uid: sub, method });
    return res.redirect(302, assertion.returnTo);
  });
}
