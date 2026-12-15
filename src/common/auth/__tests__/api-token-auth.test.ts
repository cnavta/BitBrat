/**
 * Sprint 75 (BL-013): AuthService moved to src/common/auth/api-token-auth.ts. The old path re-exports it
 * (api-gateway suites keep passing); `authenticateHash` and `cacheTtlMs` are new.
 */
import * as moved from '../api-token-auth';
import * as oldPath from '../../../services/api-gateway/auth';
import { AuthService, hashApiToken } from '../api-token-auth';

const logger: any = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

function fakeStore(rows: Map<string, any>) {
  return {
    get: jest.fn(async (_table: string, id: string) => rows.get(id) ?? null),
    set: jest.fn(async (_table: string, id: string, doc: any) => { rows.set(id, doc); }),
  } as any;
}

describe('api-token-auth (moved from api-gateway)', () => {
  it('the old path re-exports the same implementation', () => {
    expect(oldPath.AuthService).toBe(moved.AuthService);
    expect(oldPath.createApiTokenStore).toBe(moved.createApiTokenStore);
    expect(oldPath.DocumentStoreApiTokenStore).toBe(moved.DocumentStoreApiTokenStore);
    expect(typeof oldPath.devAutoGrantPermissions).toBe('function'); // the api-gateway-only helper stays on the old path
  });

  it('hashApiToken is the SHA-256 hex the rows are keyed by', () => {
    expect(hashApiToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  describe('authenticateHash', () => {
    it('validates by row ID without the token, returning owner and own permissions', async () => {
      const rows = new Map([[hashApiToken('t1'), { uid: 'owner-1', permissions: ['tool:inspect', '', 7] }]]);
      const auth = new AuthService(fakeStore(rows), logger);
      expect(await auth.authenticateHash(hashApiToken('t1'))).toEqual({ uid: 'owner-1', permissions: ['tool:inspect'] });
      expect(await auth.authenticate('t1')).toEqual({ uid: 'owner-1', permissions: ['tool:inspect'] });
    });

    it.each(['', 'unknown-hash'])('rejects %p', async (hash) => {
      expect(await new AuthService(fakeStore(new Map()), logger).authenticateHash(hash)).toBeNull();
    });

    it('rejects an expired row and an ownerless row', async () => {
      const rows = new Map<string, any>([
        ['expired', { uid: 'o', expires_at: new Date(Date.now() - 1000).toISOString() }],
        ['ownerless', { permissions: ['x'] }],
      ]);
      const auth = new AuthService(fakeStore(rows), logger);
      expect(await auth.authenticateHash('expired')).toBeNull();
      expect(await auth.authenticateHash('ownerless')).toBeNull();
    });
  });

  describe('cacheTtlMs', () => {
    const setup = (options?: { cacheTtlMs?: number }) => {
      const rows = new Map<string, any>([[hashApiToken('t1'), { uid: 'o', permissions: ['p'] }]]);
      const store = fakeStore(rows);
      return { rows, store, auth: new AuthService(store, logger, undefined, options) };
    };

    const flush = () => new Promise<void>((resolve) => setImmediate(resolve)); // lets the fire-and-forget last_used update finish

    it('by default a validated token is remembered (a second read does not touch the store)', async () => {
      const { store, auth } = setup();
      await auth.authenticate('t1');
      await flush();
      const readsAfterFirst = store.get.mock.calls.length;
      expect(await auth.authenticate('t1')).toEqual({ uid: 'o', permissions: ['p'] });
      await flush();
      expect(store.get.mock.calls.length).toBe(readsAfterFirst);
    });

    it('with 0 nothing is remembered, so a deleted row is noticed at once', async () => {
      const { rows, auth } = setup({ cacheTtlMs: 0 });
      expect(await auth.authenticateHash(hashApiToken('t1'))).not.toBeNull();
      expect(await auth.authenticateHash(hashApiToken('t1'))).not.toBeNull();
      rows.delete(hashApiToken('t1'));
      expect(await auth.authenticateHash(hashApiToken('t1'))).toBeNull();
    });

    it('with a TTL the cache is dropped after it', async () => {
      jest.useFakeTimers();
      try {
        const { rows, auth } = setup({ cacheTtlMs: 60_000 });
        await auth.authenticate('t1');
        rows.delete(hashApiToken('t1'));
        expect(await auth.authenticate('t1')).not.toBeNull(); // still cached
        jest.advanceTimersByTime(60_001);
        expect(await auth.authenticate('t1')).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
