import type { IDocumentStore } from '../../../../common/persistence/interfaces';
import { DocumentStoreUserRepo } from '../../../auth/user-repo';
import type { AdminModule } from '../../modules/module';
import { PERMISSION_CACHE_TTL_MS, PermissionResolver, type UserLookup } from '../permission-resolver';

const toolsModule: AdminModule = { id: 'tools', title: 'Tool workbench', basePath: '/tools', permission: 'tool:inspect', registerRoutes: () => undefined };
const opsModule: AdminModule = { id: 'ops', title: 'Operations', basePath: '/ops', permission: 'ops:read', registerRoutes: () => undefined };

type Row = { roles: string[]; status?: string };

function setup(rows: Record<string, Row | null>, over: { operators?: string[]; rolePermissions?: Record<string, string[]>; modules?: AdminModule[]; ttlMs?: number; maxEntries?: number } = {}) {
  const clock = { t: 1_000_000 };
  const calls: string[] = [];
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  let failing = false;
  const users: UserLookup = {
    async getById(id) {
      calls.push(id);
      if (failing) throw new Error('db down');
      return rows[id] ?? null;
    },
  };
  const resolver = new PermissionResolver({
    settings: { operators: over.operators ?? [], rolePermissions: over.rolePermissions ?? { admin: ['tool:inspect'] } },
    modules: over.modules ?? [toolsModule],
    users: () => users,
    logger: logger as any,
    now: () => clock.t,
    ...(over.ttlMs !== undefined && { ttlMs: over.ttlMs }),
    ...(over.maxEntries !== undefined && { maxEntries: over.maxEntries }),
  });
  return { resolver, clock, calls, logger, rows, fail: (v: boolean) => { failing = v; } };
}

describe('PermissionResolver (TA 7.5)', () => {
  describe('operators', () => {
    it('gives a listed ID every module permission, without reading any row', async () => {
      const { resolver, calls } = setup({}, { operators: ['twitch:91960688'], modules: [toolsModule, opsModule] });
      expect(await resolver.resolve('twitch:91960688')).toEqual(['tool:inspect', 'ops:read']);
      expect(calls).toEqual([]);
    });

    it('does not read the row of a listed ID even when that row says banned: the explicit list wins', async () => {
      const { resolver, calls } = setup({ 'twitch:1': { roles: [], status: 'banned' } }, { operators: ['twitch:1'] });
      expect(await resolver.resolve('twitch:1')).toEqual(['tool:inspect']);
      expect(calls).toEqual([]);
    });

    it('matches the platform ID exactly: another provider with the same number is not an operator', async () => {
      const { resolver } = setup({}, { operators: ['twitch:91960688'] });
      expect(await resolver.resolve('discord:91960688')).toEqual([]);
      expect(await resolver.resolve('twitch:919606880')).toEqual([]);
      expect(await resolver.resolve('Twitch:91960688')).toEqual([]);
    });
  });

  describe('roles from auth_users', () => {
    it('maps the admin role to tool:inspect with the default map', async () => {
      const { resolver } = setup({ 'twitch:5': { roles: ['admin'] } });
      expect(await resolver.resolve('twitch:5')).toEqual(['tool:inspect']);
    });

    it('unions the permissions of every role, once each, in the order given', async () => {
      const { resolver } = setup(
        { 'twitch:5': { roles: ['viewer', 'admin', 'unknown'] } },
        { rolePermissions: { admin: ['tool:inspect', 'ops:read'], viewer: ['ops:read', 'tool:view'] } },
      );
      expect(await resolver.resolve('twitch:5')).toEqual(['ops:read', 'tool:view', 'tool:inspect']);
    });

    it('gives nothing for roles the map does not know, and for no roles', async () => {
      const { resolver } = setup({ 'twitch:5': { roles: ['moderator', 'vip'] }, 'twitch:6': { roles: [] } });
      expect(await resolver.resolve('twitch:5')).toEqual([]);
      expect(await resolver.resolve('twitch:6')).toEqual([]);
    });

    it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'])('does not treat the role "%s" as a key of the map', async (role) => {
      const { resolver } = setup({ 'twitch:5': { roles: [role] } });
      expect(await resolver.resolve('twitch:5')).toEqual([]);
    });

    it('ignores a roles value that is not a list of strings', async () => {
      const { resolver } = setup({ 'twitch:5': { roles: 'admin' as unknown as string[] }, 'twitch:6': { roles: [7, null, 'admin'] as unknown as string[] } });
      expect(await resolver.resolve('twitch:5')).toEqual([]);
      expect(await resolver.resolve('twitch:6')).toEqual(['tool:inspect']);
    });

    it('does not read a roles string as a list of one-letter roles, and survives roles that cannot be read as a list at all', async () => {
      const { resolver } = setup(
        { 'twitch:1': { roles: 'abc' as unknown as string[] }, 'twitch:2': { roles: 7 as unknown as string[] }, 'twitch:3': { roles: null as unknown as string[] }, 'twitch:4': {} as Row, 'twitch:5': { roles: { a: 1 } as unknown as string[] } },
        { rolePermissions: { a: ['tool:inspect'], b: ['tool:inspect'] } },
      );
      for (const id of ['twitch:1', 'twitch:2', 'twitch:3', 'twitch:4', 'twitch:5']) expect(await resolver.resolve(id)).toEqual([]);
    });

    it.each(['banned', 'BANNED', 'Banned'])('a person with status %s gets nothing, whatever their roles', async (status) => {
      const { resolver } = setup({ 'twitch:5': { roles: ['admin'], status } });
      expect(await resolver.resolve('twitch:5')).toEqual([]);
    });

    it('other statuses do not block', async () => {
      const { resolver } = setup({ 'twitch:5': { roles: ['admin'], status: 'active' }, 'twitch:6': { roles: ['admin'], status: undefined } });
      expect(await resolver.resolve('twitch:5')).toEqual(['tool:inspect']);
      expect(await resolver.resolve('twitch:6')).toEqual(['tool:inspect']);
    });

    it('gives nothing to a person with no row', async () => {
      const { resolver } = setup({});
      expect(await resolver.resolve('twitch:404')).toEqual([]);
    });

    it('uses the configured role map, not the default', async () => {
      const { resolver } = setup({ 'twitch:5': { roles: ['admin'] }, 'twitch:6': { roles: ['tooling'] } }, { rolePermissions: { tooling: ['tool:inspect'] } });
      expect(await resolver.resolve('twitch:5')).toEqual([]);
      expect(await resolver.resolve('twitch:6')).toEqual(['tool:inspect']);
    });
  });

  describe('the 60-second cache', () => {
    it('defaults to 60 seconds', () => {
      expect(PERMISSION_CACHE_TTL_MS).toBe(60_000);
    });

    it('reads a row once within the time, and again after it', async () => {
      const { resolver, clock, calls, rows } = setup({ 'twitch:5': { roles: ['admin'] } });
      expect(await resolver.resolve('twitch:5')).toEqual(['tool:inspect']);
      clock.t += 59_999;
      expect(await resolver.resolve('twitch:5')).toEqual(['tool:inspect']);
      expect(calls).toEqual(['twitch:5']);
      // A revoked grant is seen once the cache runs out, and not before.
      rows['twitch:5'] = { roles: [] };
      clock.t += 1;
      expect(await resolver.resolve('twitch:5')).toEqual([]);
      expect(calls).toEqual(['twitch:5', 'twitch:5']);
    });

    it('a ban is seen after the cache runs out', async () => {
      const { resolver, clock, rows } = setup({ 'twitch:5': { roles: ['admin'] } });
      expect(await resolver.resolve('twitch:5')).toEqual(['tool:inspect']);
      rows['twitch:5'] = { roles: ['admin'], status: 'banned' };
      clock.t += 60_000;
      expect(await resolver.resolve('twitch:5')).toEqual([]);
    });

    it('remembers "no row" too, per ID', async () => {
      const { resolver, calls } = setup({});
      await resolver.resolve('twitch:404');
      await resolver.resolve('twitch:404');
      await resolver.resolve('twitch:405');
      expect(calls).toEqual(['twitch:404', 'twitch:405']);
    });

    it('does not let a caller change what is remembered, whether the answer came from the store or from the cache', async () => {
      const { resolver } = setup({ 'twitch:5': { roles: ['admin'] } });
      (await resolver.resolve('twitch:5')).push('everything:all'); // from the store
      const cached = await resolver.resolve('twitch:5');
      expect(cached).toEqual(['tool:inspect']);
      cached.push('everything:all'); // from the cache
      expect(await resolver.resolve('twitch:5')).toEqual(['tool:inspect']);
    });

    /** The remembered IDs: the bound on memory is part of the contract, so it is looked at directly. */
    const remembered = (resolver: PermissionResolver): number => (resolver as unknown as { cache: Map<string, unknown> }).cache.size;

    it('does not cache at all with a time of 0: it reads every time and remembers nothing', async () => {
      const { resolver, calls } = setup({ 'twitch:5': { roles: ['admin'] } }, { ttlMs: 0 });
      await resolver.resolve('twitch:5');
      await resolver.resolve('twitch:5');
      expect(calls).toHaveLength(2);
      expect(remembered(resolver)).toBe(0);
    });

    it('remembers up to 1000 IDs by default, and no more', async () => {
      const { resolver, calls } = setup({});
      for (let i = 0; i < 1001; i++) await resolver.resolve(`twitch:${i}`);
      expect(remembered(resolver)).toBe(1000);
      calls.length = 0;
      await resolver.resolve('twitch:1000'); // the newest is kept
      await resolver.resolve('twitch:500');
      expect(calls).toEqual([]);
      await resolver.resolve('twitch:0'); // the oldest went
      expect(calls).toEqual(['twitch:0']);
    });

    it('a full table clears every expired ID at once, not just enough to fit one more', async () => {
      const { resolver, clock } = setup({}, { maxEntries: 3 });
      for (const id of ['twitch:1', 'twitch:2', 'twitch:3']) await resolver.resolve(id);
      expect(remembered(resolver)).toBe(3);
      clock.t += 60_000;
      await resolver.resolve('twitch:4');
      expect(remembered(resolver)).toBe(1);
    });

    it('keeps at most maxEntries IDs, dropping expired ones first and then the oldest', async () => {
      const { resolver, clock, calls } = setup({ 'twitch:1': { roles: ['admin'] }, 'twitch:2': { roles: ['admin'] }, 'twitch:3': { roles: ['admin'] } }, { maxEntries: 2 });
      await resolver.resolve('twitch:1');
      await resolver.resolve('twitch:2');
      await resolver.resolve('twitch:3'); // full: the oldest (1) goes
      calls.length = 0;
      await resolver.resolve('twitch:2');
      await resolver.resolve('twitch:3');
      expect(calls).toEqual([]);
      await resolver.resolve('twitch:1');
      expect(calls).toEqual(['twitch:1']);
      // Expired entries are dropped before live ones.
      clock.t += 60_001;
      calls.length = 0;
      await resolver.resolve('twitch:2'); // 1 and 3 are expired too; the table makes room by dropping expired entries
      expect(calls).toEqual(['twitch:2']);
    });
  });

  describe('a store that cannot be read', () => {
    it('gives nothing, logs the failure without the error detail of a caller, and does not cache it', async () => {
      const { resolver, calls, logger, fail } = setup({ 'twitch:5': { roles: ['admin'] } });
      fail(true);
      expect(await resolver.resolve('twitch:5')).toEqual([]);
      expect(logger.error).toHaveBeenCalledWith('admin_ui.auth.users_unavailable', { uid: 'twitch:5', error: 'db down' });
      fail(false);
      expect(await resolver.resolve('twitch:5')).toEqual(['tool:inspect']); // the next request tries again
      expect(calls).toEqual(['twitch:5', 'twitch:5']);
    });

    it('treats a store that cannot even be created the same way', async () => {
      const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
      const resolver = new PermissionResolver({
        settings: { operators: [], rolePermissions: { admin: ['tool:inspect'] } },
        modules: [toolsModule],
        users: () => { throw new Error('documentStore resource is not available'); },
        logger: logger as any,
      });
      expect(await resolver.resolve('twitch:5')).toEqual([]);
      expect(logger.error).toHaveBeenCalled();
    });

    it('still serves operators while the store is down', async () => {
      const { resolver, fail } = setup({}, { operators: ['twitch:1'] });
      fail(true);
      expect(await resolver.resolve('twitch:1')).toEqual(['tool:inspect']);
    });
  });

  describe('the lookup only reads', () => {
    it('with the real UserRepo over a document store: one get of auth_users/<id>, and no write of any kind', async () => {
      const seen: string[] = [];
      const forbidden = (name: string) => async (...args: unknown[]) => {
        seen.push(`${name}(${args.map(String).join(',')})`);
        throw new Error(`${name} must not be called`);
      };
      const store = {
        get: async (collection: string, id: string) => {
          seen.push(`get(${collection},${id})`);
          return { roles: ['admin'], status: 'active', displayName: 'Operator' };
        },
        set: forbidden('set'), delete: forbidden('delete'), update: forbidden('update'), query: forbidden('query'), batch: forbidden('batch'),
        transaction: forbidden('transaction'), create: forbidden('create'), upsert: forbidden('upsert'),
      } as unknown as IDocumentStore;
      const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
      const resolver = new PermissionResolver({
        settings: { operators: [], rolePermissions: { admin: ['tool:inspect'] } },
        modules: [toolsModule],
        users: () => new DocumentStoreUserRepo(store),
        logger: logger as any,
      });
      expect(await resolver.resolve('twitch:91960688')).toEqual(['tool:inspect']);
      expect(seen).toEqual(['get(auth_users,twitch:91960688)']);
      expect(logger.error).not.toHaveBeenCalled();
    });
  });
});
