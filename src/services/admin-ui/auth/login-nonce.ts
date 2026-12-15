/**
 * The browser half of the sign-in binding (Sprint 75, technical-architecture.md 7.3).
 *
 * `GET /auth/login/:provider` puts a random nonce in `bb_admin_login` and sends only its SHA-256 (`nonceHash`) to
 * oauth-flow. The assertion that comes back carries that hash, and `/auth/callback` accepts it only from the browser
 * that holds the nonce: a stolen assertion URL is useless to anyone else. The cookie is HttpOnly, SameSite=Lax (a
 * top-level GET back from oauth-flow carries it), limited to `/auth`, and lives as long as a sign-in request.
 */
import { randomBytes } from 'crypto';
import type { Request } from 'express';
import { parse, serialize } from 'cookie';
import { LOGIN_REQUEST_TTL_SECONDS } from '../../../common/security/operator-login';
import { isHttps } from './session';

export const LOGIN_NONCE_COOKIE = 'bb_admin_login';

export function newLoginNonce(): string {
  return randomBytes(32).toString('base64url');
}

export function loginNonceCookie(req: Request, nonce: string): string {
  return serialize(LOGIN_NONCE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/auth',
    secure: isHttps(req),
    maxAge: LOGIN_REQUEST_TTL_SECONDS,
  });
}

/** The header value that removes the nonce cookie. */
export function clearedLoginNonceCookie(req: Request): string {
  return serialize(LOGIN_NONCE_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/auth', secure: isHttps(req), maxAge: 0, expires: new Date(0) });
}

export function readLoginNonce(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const value = parse(header)[LOGIN_NONCE_COOKIE];
  return value && value.length <= 200 ? value : null;
}
