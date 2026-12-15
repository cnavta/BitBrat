/**
 * The admin-ui session cookie (Sprint 75, technical-architecture.md 7.4).
 *
 * `bb_admin_session` is a signed token holding identity only. For an API-token sign-in it holds the token's row
 * ID (the SHA-256 of the token), never the token. Attributes: HttpOnly, SameSite=Lax, Path=/, and Secure when the
 * request arrived over HTTPS. Cookies are parsed and written with the `cookie` package.
 */
import type { Request } from 'express';
import { parse, serialize } from 'cookie';
import { issueToken, verifyToken } from '../../../common/security/signed-token';
import type { Principal } from './principal';

export const SESSION_COOKIE = 'bb_admin_session';

export interface SessionPayload {
  uid: string;
  displayName?: string;
  method: Principal['method'];
  /** `api_tokens` row ID; set only for method `api-token`. */
  tokenId?: string;
  iat: number;
  exp: number;
}

const METHODS: readonly string[] = ['oauth:twitch', 'oauth:discord', 'api-token', 'dev'];

/** True when the request reached us over HTTPS, directly or through a proxy that says so. */
export function isHttps(req: Request): boolean {
  const forwarded = req.headers['x-forwarded-proto'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim().toLowerCase();
  if (first) return first === 'https';
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

export function sessionCookie(
  req: Request,
  secret: string,
  ttlHours: number,
  who: { uid: string; displayName?: string; method: Principal['method']; tokenId?: string },
): string {
  const ttlSeconds = Math.round(ttlHours * 3600);
  const payload = {
    uid: who.uid,
    method: who.method,
    ...(who.displayName !== undefined && { displayName: who.displayName }),
    ...(who.tokenId !== undefined && { tokenId: who.tokenId }),
  };
  return serialize(SESSION_COOKIE, issueToken(payload, secret, ttlSeconds), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttps(req),
    maxAge: ttlSeconds,
  });
}

/** The header value that removes the cookie. */
export function clearedSessionCookie(req: Request): string {
  return serialize(SESSION_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/', secure: isHttps(req), maxAge: 0, expires: new Date(0) });
}

/** The verified session of a request, or null (no cookie, bad signature, expired, or an unusable payload). */
export function readSession(req: Request, secret: string): SessionPayload | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const raw = parse(header)[SESSION_COOKIE];
  if (!raw) return null;
  const payload = verifyToken<Partial<SessionPayload>>(raw, secret);
  if (!payload) return null;
  if (typeof payload.uid !== 'string' || payload.uid.length === 0) return null;
  if (typeof payload.method !== 'string' || !METHODS.includes(payload.method)) return null;
  if (payload.method === 'api-token' && (typeof payload.tokenId !== 'string' || payload.tokenId.length === 0)) return null;
  if (payload.method.startsWith('oauth:') && !payload.uid.startsWith(`${payload.method.slice('oauth:'.length)}:`)) return null;
  return payload as SessionPayload;
}
