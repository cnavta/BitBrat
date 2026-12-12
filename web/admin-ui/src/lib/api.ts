/**
 * Fetch wrapper for `/api` and `/auth` (technical-architecture.md 8.1): turns the server's error envelope and every
 * transport failure into one typed error, and checks each answer against its contract schema before it is used.
 */
import { apiErrorSchema, type ApiError } from '@contracts';

/** Codes of the server's envelope, plus the two failures that never reach it. */
export type ApiFailureCode = ApiError['error']['code'] | 'network' | 'invalid_response';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiFailureCode;
  readonly details: unknown;

  constructor(status: number, code: ApiFailureCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** What a Zod schema offers: enough to check an answer without importing Zod types here. */
export interface Parser<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false };
}

export interface RequestOptions {
  signal?: AbortSignal;
}

const UNREADABLE = Symbol('unreadable');

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return UNREADABLE;
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, parser: Parser<T>, body: unknown, opts: RequestOptions): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(opts.signal && { signal: opts.signal }),
    });
  } catch (err) {
    // An aborted request is the caller's own doing: let it through unchanged.
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiRequestError(0, 'network', 'The server could not be reached.');
  }

  const json = await readBody(res);
  if (!res.ok) {
    const envelope = apiErrorSchema.safeParse(json);
    if (envelope.success) {
      const { code, message, details } = envelope.data.error;
      throw new ApiRequestError(res.status, code, message, details);
    }
    throw new ApiRequestError(res.status, 'invalid_response', `The server answered ${res.status}.`);
  }
  const parsed = parser.safeParse(json);
  if (!parsed.success) throw new ApiRequestError(res.status, 'invalid_response', 'The server answered in an unexpected form.');
  return parsed.data;
}

export const apiGet = <T>(path: string, parser: Parser<T>, opts: RequestOptions = {}): Promise<T> => request('GET', path, parser, undefined, opts);

export const apiPost = <T>(path: string, body: unknown, parser: Parser<T>, opts: RequestOptions = {}): Promise<T> =>
  request('POST', path, parser, body, opts);
