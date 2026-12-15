import { z } from 'zod';
import { API_ERROR_CODES } from '@contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  CatalogUnavailableError,
  EnvironmentMismatchError,
  ForbiddenError,
  UnauthenticatedError,
  UpstreamUnavailableError,
  apiGet,
  apiPost,
} from './api';
import { installFetch } from '../test/helpers';

const thing = z.object({ n: z.number() });

const failure = async (p: Promise<unknown>): Promise<ApiRequestError> => {
  try {
    await p;
  } catch (err) {
    if (err instanceof ApiRequestError) return err;
    throw err;
  }
  throw new Error('expected the request to fail');
};

describe('apiGet', () => {
  it('returns the checked body and sends the request as a same-origin JSON read', async () => {
    const { calls } = installFetch({ 'GET /api/x': { body: { n: 1 } } });
    await expect(apiGet('/api/x', thing)).resolves.toEqual({ n: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.credentials).toBe('same-origin');
    expect(calls[0]?.headers.accept).toBe('application/json');
    expect(calls[0]?.headers['content-type']).toBeUndefined();
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('turns the error envelope into a typed error with status, code, message and details', async () => {
    installFetch({ 'GET /api/x': { status: 403, body: { error: { code: 'forbidden', message: 'No.', details: { permission: 'tool:inspect' } } } } });
    const err = await failure(apiGet('/api/x', thing));
    expect([err.status, err.code, err.message, err.details]).toEqual([403, 'forbidden', 'No.', { permission: 'tool:inspect' }]);
  });

  it('calls an error body that is not the envelope an invalid response, without echoing it', async () => {
    installFetch({ 'GET /api/x': { status: 502, body: '<html>secret upstream page</html>' } });
    const err = await failure(apiGet('/api/x', thing));
    expect([err.status, err.code, err.message]).toEqual([502, 'invalid_response', 'The server answered 502.']);
  });

  it('calls a success body that fails the schema an invalid response', async () => {
    installFetch({ 'GET /api/x': { body: { n: 'one' } } });
    const err = await failure(apiGet('/api/x', thing));
    expect([err.code, err.message]).toEqual(['invalid_response', 'The server answered in an unexpected form.']);
  });

  it('calls a success body that is not JSON an invalid response', async () => {
    installFetch({ 'GET /api/x': { body: 'not json' } });
    expect((await failure(apiGet('/api/x', thing))).code).toBe('invalid_response');
  });

  it('reports a transport failure as "network" with fixed text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('connect ECONNREFUSED 10.0.0.7:3000')));
    const err = await failure(apiGet('/api/x', thing));
    expect([err.status, err.code, err.message]).toEqual([0, 'network', 'The server could not be reached.']);
  });

  it('lets an aborted request through unchanged', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError')));
    await expect(apiGet('/api/x', thing)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('passes the abort signal on', async () => {
    const { calls } = installFetch({ 'GET /api/x': { body: { n: 1 } } });
    const controller = new AbortController();
    await apiGet('/api/x', thing, { signal: controller.signal });
    expect(calls[0]?.init.signal).toBe(controller.signal);
  });
});

describe('apiPost', () => {
  it('sends a JSON body with its content type', async () => {
    const { calls } = installFetch({ 'POST /auth/x': { body: { n: 2 } } });
    await expect(apiPost('/auth/x', { token: 'abc' }, thing)).resolves.toEqual({ n: 2 });
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers['content-type']).toBe('application/json');
    expect(calls[0]?.body).toEqual({ token: 'abc' });
  });
});

describe('the typed errors of the error envelope', () => {
  const STATUS: Record<string, number> = {
    unauthenticated: 401,
    forbidden: 403,
    environment_mismatch: 409,
    catalog_unavailable: 503,
    upstream_unavailable: 502,
  };
  const TYPED = [
    ['unauthenticated', UnauthenticatedError],
    ['forbidden', ForbiddenError],
    ['environment_mismatch', EnvironmentMismatchError],
    ['catalog_unavailable', CatalogUnavailableError],
    ['upstream_unavailable', UpstreamUnavailableError],
  ] as const;

  it.each(TYPED)('turns %s into its own class, still an ApiRequestError with status, code, message and details', async (code, Class) => {
    installFetch({ 'GET /api/x': { status: STATUS[code], body: { error: { code, message: `Message for ${code}.`, details: { extra: 1 } } } } });
    const err = await failure(apiGet('/api/x', thing));
    expect(err).toBeInstanceOf(Class);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.name).toBe(Class.name);
    expect([err.status, err.code, err.message, err.details]).toEqual([STATUS[code], code, `Message for ${code}.`, { extra: 1 }]);
  });

  it('does not mix the classes up: each code gives exactly one of them', async () => {
    for (const [code] of TYPED) {
      installFetch({ 'GET /api/x': { status: STATUS[code], body: { error: { code, message: 'm' } } } });
      const err = await failure(apiGet('/api/x', thing));
      expect(TYPED.filter(([, Class]) => err instanceof Class).map(([c]) => c)).toEqual([code]);
    }
  });

  it('keeps every other code of the envelope a plain ApiRequestError', async () => {
    const typed = new Set<string>(TYPED.map(([code]) => code));
    const others = API_ERROR_CODES.filter((code) => !typed.has(code));
    expect(others).toEqual(['invalid_request', 'not_found', 'internal_error']);
    for (const code of others) {
      installFetch({ 'GET /api/x': { status: 400, body: { error: { code, message: 'm' } } } });
      const err = await failure(apiGet('/api/x', thing));
      expect(err.constructor).toBe(ApiRequestError);
      expect(err.code).toBe(code);
    }
  });

  it('gives the environment the server serves on an environment mismatch', async () => {
    installFetch({ 'GET /api/x': { status: 409, body: { error: { code: 'environment_mismatch', message: 'm', details: { environment: 'staging' } } } } });
    const err = await failure(apiGet('/api/x', thing));
    expect(err).toBeInstanceOf(EnvironmentMismatchError);
    expect((err as EnvironmentMismatchError).serverEnvironment).toBe('staging');
  });

  it.each([[undefined], [null], ['staging'], [{}], [{ environment: 7 }], [{ environment: ['staging'] }]])(
    'has no server environment when the details are %j',
    async (details) => {
      installFetch({ 'GET /api/x': { status: 409, body: { error: { code: 'environment_mismatch', message: 'm', details } } } });
      expect(((await failure(apiGet('/api/x', thing))) as EnvironmentMismatchError).serverEnvironment).toBeUndefined();
    },
  );

  it.each(['catalog_unavailable', 'upstream_unavailable'] as const)('passes the registry failure code of %s on, and has none when the server sent none', async (code) => {
    installFetch({ 'GET /api/x': { status: 503, body: { error: { code, message: 'm', details: { code: 'timeout' } } } } });
    expect(((await failure(apiGet('/api/x', thing))) as CatalogUnavailableError).registryCode).toBe('timeout');
    installFetch({ 'GET /api/x': { status: 503, body: { error: { code, message: 'm' } } } });
    expect(((await failure(apiGet('/api/x', thing))) as CatalogUnavailableError).registryCode).toBeUndefined();
    installFetch({ 'GET /api/x': { status: 503, body: { error: { code, message: 'm', details: { code: 5 } } } } });
    expect(((await failure(apiGet('/api/x', thing))) as CatalogUnavailableError).registryCode).toBeUndefined();
  });

  it('also types the errors of a POST, such as a token the server does not accept', async () => {
    installFetch({ 'POST /auth/token': { status: 401, body: { error: { code: 'unauthenticated', message: 'The token is not valid' } } } });
    const err = await failure(apiPost('/auth/token', { token: 'x' }, thing));
    expect(err).toBeInstanceOf(UnauthenticatedError);
    expect(err.message).toBe('The token is not valid');
  });

  it('leaves transport and shape failures as plain errors with their own codes', async () => {
    installFetch({ 'GET /api/x': { status: 502, body: 'gateway page' } });
    const bad = await failure(apiGet('/api/x', thing));
    expect([bad.constructor, bad.code]).toEqual([ApiRequestError, 'invalid_response']);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('down')));
    const down = await failure(apiGet('/api/x', thing));
    expect([down.constructor, down.code]).toEqual([ApiRequestError, 'network']);
  });
});
