/**
 * Signed tokens (Sprint 75, technical-architecture.md section 7.4).
 *
 * A token is `base64url(JSON payload) + '.' + base64url(HMAC-SHA256(secret, first part))`. It carries
 * identity or a short-lived hand-off between Bits (admin-ui session cookie, the oauth-flow login
 * request, state and assertion). It is signed, not encrypted: never put a secret in the payload.
 *
 * Times are epoch seconds: `iat` and `exp` in the payload, and the optional `now` argument.
 */
import { createHmac, timingSafeEqual } from 'crypto';

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const SIGNATURE_BYTES = 32; // HMAC-SHA256

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function requireSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('signed-token: a non-empty secret is required (there is no default secret)');
  }
}

function mac(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(body).digest();
}

/** Sign a payload exactly as given. Add `exp` yourself, or use {@link issueToken}. */
export function signToken(payload: object, secret: string): string {
  requireSecret(secret);
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${mac(secret, body).toString('base64url')}`;
}

/** Sign a payload with `iat` (now) and `exp` (now + ttlSeconds) added. */
export function issueToken(payload: object, secret: string, ttlSeconds: number, now: number = nowSeconds()): string {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) throw new Error('signed-token: ttlSeconds must be positive');
  return signToken({ ...payload, iat: now, exp: now + ttlSeconds }, secret);
}

/**
 * Verify a token and return its payload, or `null` for any of: malformed token, signature of the
 * wrong length or value, a payload that is not a JSON object, a missing or non-numeric `exp`, or an
 * `exp` that is not in the future.
 */
export function verifyToken<T = Record<string, unknown>>(token: string, secret: string, now: number = nowSeconds()): T | null {
  requireSecret(secret);
  if (typeof token !== 'string' || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!BASE64URL.test(body) || !BASE64URL.test(signature)) return null;

  const given = Buffer.from(signature, 'base64url');
  if (given.length !== SIGNATURE_BYTES) return null;
  const expected = mac(secret, body);
  if (!timingSafeEqual(given, expected)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const exp = (payload as { exp?: unknown }).exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= now) return null;
  return payload as T;
}
