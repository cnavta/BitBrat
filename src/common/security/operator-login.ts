/**
 * Operator sign-in hand-off (Sprint 75, technical-architecture.md 7.3).
 *
 * oauth-flow is the identity broker and admin-ui keeps the session. Three signed tokens (see signed-token.ts)
 * pass between them, all signed with `OPERATOR_LOGIN_SECRET`:
 *
 *   request    admin-ui  -> oauth-flow  (query of /oauth/login/:provider/start)     10 minutes
 *   state      oauth-flow -> provider -> oauth-flow (state of the provider round trip) 10 minutes
 *   assertion  oauth-flow -> admin-ui   (query of admin-ui's /auth/callback)         60 seconds
 *
 * Every token carries a `purpose` so that one kind can never be accepted as another (they share one key).
 * The assertion is the only credential that appears in a URL. It is bound to the browser by `nonceHash`, the
 * SHA-256 of a nonce that admin-ui keeps in an HttpOnly cookie, and it is single-use (`jti`).
 */
import { createHash } from 'crypto';

export const LOGIN_REQUEST_PURPOSE = 'login-request';
export const LOGIN_STATE_PURPOSE = 'login';
export const LOGIN_ASSERTION_PURPOSE = 'login-assertion';

export const LOGIN_REQUEST_TTL_SECONDS = 10 * 60;
export const LOGIN_STATE_TTL_SECONDS = 10 * 60;
export const LOGIN_ASSERTION_TTL_SECONDS = 60;

/** What admin-ui asks oauth-flow for. */
export interface LoginRequestPayload {
  purpose: typeof LOGIN_REQUEST_PURPOSE;
  client: string;
  nonceHash: string;
  returnTo: string;
  iat: number;
  exp: number;
}

/** The state oauth-flow sends to the provider and gets back. */
export interface LoginStatePayload {
  purpose: typeof LOGIN_STATE_PURPOSE;
  provider: string;
  client: string;
  nonceHash: string;
  returnTo: string;
  iat: number;
  exp: number;
}

/** What oauth-flow hands to the client: who signed in, and nothing else. */
export interface LoginAssertionPayload {
  purpose: typeof LOGIN_ASSERTION_PURPOSE;
  /** Platform ID, `<provider>:<provider user id>`, e.g. `twitch:91960688`. */
  sub: string;
  provider: string;
  username?: string;
  client: string;
  nonceHash: string;
  returnTo: string;
  jti: string;
  iat: number;
  exp: number;
}

/** SHA-256 of the browser nonce, lower-case hex (64 characters). */
export function nonceHashOf(nonce: string): string {
  return createHash('sha256').update(nonce, 'utf8').digest('hex');
}

export function isNonceHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

const MAX_RETURN_TO = 2048;

/**
 * True for a same-origin path: one leading `/`, then not `/` or `\` (browsers read `//host` and `/\host` as
 * another origin), no backslash anywhere, no control character, and it still resolves to the same origin.
 */
export function isSafeReturnTo(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_RETURN_TO) return false;
  if (value[0] !== '/' || value[1] === '/' || value[1] === '\\') return false;
  if (value.includes('\\')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    return new URL(value, 'http://return-to.invalid').origin === 'http://return-to.invalid';
  } catch {
    return false;
  }
}
