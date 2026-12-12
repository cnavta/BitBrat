import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, apiGet, apiPost } from './api';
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
