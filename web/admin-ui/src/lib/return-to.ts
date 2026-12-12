/**
 * Where to go after signing in. The value comes from the address bar (`/login?return_to=...`), so it is untrusted:
 * only a path inside this application is accepted, anything else falls back (no open redirect).
 */
const ORIGIN = 'http://return-to.invalid';
const MAX_LENGTH = 2000;

export function safeReturnTo(raw: string | null | undefined, fallback = '/'): string {
  if (!raw || raw.length > MAX_LENGTH) return fallback;
  // Browsers drop tabs and line breaks inside a URL, so `/\t/evil.example` would become `//evil.example`.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return fallback;
  let url: URL;
  try {
    url = new URL(raw, ORIGIN);
  } catch {
    return fallback;
  }
  if (url.origin !== ORIGIN) return fallback;
  if (url.pathname === '/login' || url.pathname.startsWith('/login/')) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in page address that brings the visitor back to `location`. */
export function loginPath(location: { pathname: string; search: string; hash?: string }): string {
  const target = `${location.pathname}${location.search}${location.hash ?? ''}`;
  return target === '/' ? '/login' : `/login?return_to=${encodeURIComponent(target)}`;
}
