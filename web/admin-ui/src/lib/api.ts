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

/** The server says the caller is not signed in (or the session ended). */
export class UnauthenticatedError extends ApiRequestError {
  declare readonly code: 'unauthenticated';
  constructor(status: number, message: string, details?: unknown) {
    super(status, 'unauthenticated', message, details);
    this.name = 'UnauthenticatedError';
  }
}

/** Signed in, but without the permission the module needs. */
export class ForbiddenError extends ApiRequestError {
  declare readonly code: 'forbidden';
  constructor(status: number, message: string, details?: unknown) {
    super(status, 'forbidden', message, details);
    this.name = 'ForbiddenError';
  }
}

/** The link names another environment than the one this server serves. */
export class EnvironmentMismatchError extends ApiRequestError {
  declare readonly code: 'environment_mismatch';
  /** The environment this server serves, when the server said so. */
  readonly serverEnvironment: string | undefined;
  constructor(status: number, message: string, details?: unknown) {
    super(status, 'environment_mismatch', message, details);
    this.name = 'EnvironmentMismatchError';
    this.serverEnvironment = stringField(details, 'environment');
  }
}

/** The tool registry could not be read, so the catalogue is unavailable. */
export class CatalogUnavailableError extends ApiRequestError {
  declare readonly code: 'catalog_unavailable';
  /** The registry's own failure code, when the server passed it on. */
  readonly registryCode: string | undefined;
  constructor(status: number, message: string, details?: unknown) {
    super(status, 'catalog_unavailable', message, details);
    this.name = 'CatalogUnavailableError';
    this.registryCode = stringField(details, 'code');
  }
}

/** A service the read depends on (registry, tool-orchestrator, llm-bot) did not answer. */
export class UpstreamUnavailableError extends ApiRequestError {
  declare readonly code: 'upstream_unavailable';
  readonly registryCode: string | undefined;
  constructor(status: number, message: string, details?: unknown) {
    super(status, 'upstream_unavailable', message, details);
    this.name = 'UpstreamUnavailableError';
    this.registryCode = stringField(details, 'code');
  }
}

function stringField(details: unknown, key: string): string | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

/** The error for one envelope: a specific class for the codes the application reacts to, the general one otherwise. */
export function envelopeError(status: number, code: ApiError['error']['code'], message: string, details?: unknown): ApiRequestError {
  switch (code) {
    case 'unauthenticated':
      return new UnauthenticatedError(status, message, details);
    case 'forbidden':
      return new ForbiddenError(status, message, details);
    case 'environment_mismatch':
      return new EnvironmentMismatchError(status, message, details);
    case 'catalog_unavailable':
      return new CatalogUnavailableError(status, message, details);
    case 'upstream_unavailable':
      return new UpstreamUnavailableError(status, message, details);
    default:
      return new ApiRequestError(status, code, message, details);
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
      throw envelopeError(res.status, code, message, details);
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
