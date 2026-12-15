/**
 * Inquiry state in the address bar (technical-architecture.md 4.8, 8.2 and D-16).
 *
 * The URL is the only store of what the operator is looking at, so a link can be shared and a reload gives the same
 * view. The codec is the contract's own: the parameter names and the order they are written in come from `@contracts`,
 * and every value is read through the contract's schema, so the browser, the HTTP API and the agent tools agree.
 *
 * Two rules from the contract are kept here, not in each view:
 * - every link and API request carries `env`, so a link made on one environment never answers from another;
 * - `refresh` is never written into a link (and is not read from one): it is a one-off request to bypass caches.
 */
import { INQUIRY_URL_KEYS, inquirySchema, type Inquiry } from '@contracts';

/** A parameter that may appear in a link. */
export type InquiryKey = (typeof INQUIRY_URL_KEYS)[number];

export interface ParsedInquiry {
  inquiry: Inquiry;
  /** Parameters that were present with a value the contract does not accept; none of them is in `inquiry`. */
  rejected: InquiryKey[];
}

/**
 * Reads an inquiry from a query string. A value the contract rejects is dropped and reported instead of failing the
 * whole read, so one bad parameter in a shared link does not blank the page. Empty values count as absent; a repeated
 * parameter uses its first value; unknown parameters (and `refresh`) are ignored.
 */
export function parseInquiry(search: string | URLSearchParams): ParsedInquiry {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const inquiry: Record<string, unknown> = {};
  const rejected: InquiryKey[] = [];
  for (const key of INQUIRY_URL_KEYS) {
    const raw = params.get(key);
    if (raw === null || raw === '') continue;
    const parsed = inquirySchema.shape[key].safeParse(raw);
    if (!parsed.success) {
      rejected.push(key);
      continue;
    }
    if (parsed.data !== undefined) inquiry[key] = parsed.data;
  }
  return { inquiry: inquiry as Inquiry, rejected };
}

export interface InquiryQueryOptions {
  /** Ask the server to bypass its caches for this one request. Only an API request may carry it. */
  refresh?: boolean;
  /** Only these parameters are written (what the receiving route reads). `env` is always written. */
  keys?: readonly InquiryKey[];
}

function requireEnvironment(env: string): void {
  if (env === '') throw new Error('An inquiry link needs the environment name.');
}

function requirePath(path: string): void {
  if (!path.startsWith('/') || /[?#]/.test(path)) throw new Error('Expected a path without a query or fragment.');
}

function write(inquiry: Inquiry, env: string, opts: InquiryQueryOptions): string {
  requireEnvironment(env);
  const wanted = opts.keys ? new Set<InquiryKey>(opts.keys) : undefined;
  const params = new URLSearchParams();
  params.set('env', env);
  for (const key of INQUIRY_URL_KEYS) {
    if (key === 'env' || (wanted && !wanted.has(key))) continue;
    const value = inquiry[key];
    // `false` is the default for a flag, so it is left out; an empty filter is no filter.
    if (value === undefined || value === false || value === '') continue;
    params.set(key, value === true ? '1' : value);
  }
  if (opts.refresh) params.set('refresh', '1');
  return `?${params.toString()}`;
}

/** The query string of a share link. Always begins with `?env=`; never contains `refresh`. */
export function inquirySearch(inquiry: Inquiry, env: string): string {
  return write(inquiry, env, {});
}

/** A path of this application with the inquiry as its query string. */
export function inquiryLink(path: string, inquiry: Inquiry, env: string): string {
  requirePath(path);
  return `${path}${inquirySearch(inquiry, env)}`;
}

/** An API address for the inquiry. The only place `refresh` can be written. */
export function inquiryApiPath(path: string, inquiry: Inquiry, env: string, opts: InquiryQueryOptions = {}): string {
  requirePath(path);
  return `${path}${write(inquiry, env, opts)}`;
}
