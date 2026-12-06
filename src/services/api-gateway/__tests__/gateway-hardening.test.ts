/**
 * api-gateway hardening (Sprint 72, BL-019, D15).
 *
 * Regression for the REQ-004 escalation: an anonymous client connecting with
 * `?userId=brat-dev-mcp:x` received `event:inject` through the prefix auto-grant and could then inject
 * events with any identity. Permissions now come only from the validated token; the override changes
 * only the routing/display id; every published event carries the gateway-owned ingress.principal.
 */
import crypto from 'crypto';
import { AuthService, devAutoGrantPermissions } from '../auth';
import { resolveConnection, framePrincipal, ANONYMOUS_PRINCIPAL } from '../principal';
import { IngressManager } from '../ingress';
import { buildErrorFrame } from '../error-frame';
import type { InternalEventV2 } from '../../../types/events';

const logger: any = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

/** AuthService over an in-memory IDocumentStore-shaped token table (no pg pool). */
function authServiceWith(tokens: Record<string, Record<string, unknown>>) {
  const docs = new Map<string, any>();
  for (const [token, data] of Object.entries(tokens)) {
    docs.set(crypto.createHash('sha256').update(token).digest('hex'), data);
  }
  const store: any = {
    get: jest.fn(async (_table: string, id: string) => docs.get(id) ?? null),
    set: jest.fn(async () => undefined),
  };
  return new AuthService(store, logger);
}

const auth = authServiceWith({
  'tok-none': { userId: 'seeded-user' },                                        // brat seed shape (camelCase owner)
  'tok-inject': { uid: 'dev-user', permissions: ['event:inject'] },
  'tok-import': { user_id: 'importer', permissions: ['mcp:import'] },
  'tok-ownerless': { permissions: ['event:inject'] },
  'tok-expired': { uid: 'old', expires_at: '2020-01-01T00:00:00Z', permissions: ['event:inject'] },
});

const resolve = (o: Partial<Parameters<typeof resolveConnection>[0]>) => resolveConnection({
  allowAnonymous: true, devAutoGrant: false, authenticate: (t) => auth.authenticate(t), ...o,
});

describe('AuthService.authenticate: permissions from the token only', () => {
  it.each([
    ['the seeded userId owner key', 'tok-none', { uid: 'seeded-user', permissions: [] }],
    ['the token\'s own permissions', 'tok-inject', { uid: 'dev-user', permissions: ['event:inject'] }],
    ['the user_id owner key', 'tok-import', { uid: 'importer', permissions: ['mcp:import'] }],
  ])('resolves %s', async (_label, token, expected) => {
    await expect(auth.authenticate(token)).resolves.toEqual(expected);
    await expect(auth.authenticate(token)).resolves.toEqual(expected); // cached path
  });

  it.each([['an unknown token', 'tok-unknown'], ['a token without an owner', 'tok-ownerless'], ['an expired token', 'tok-expired'], ['an empty token', '']])(
    'rejects %s', async (_label, token) => {
      await expect(auth.authenticate(token)).resolves.toBeNull();
    },
  );

  it('no longer offers a permission lookup by user id', () => {
    expect((auth as any).getUserPermissions).toBeUndefined();
  });

  it('the dev auto-grant only ever yields event:inject for the dev prefixes', () => {
    expect(devAutoGrantPermissions('brat-dev-mcp:chat')).toEqual(['event:inject']);
    expect(devAutoGrantPermissions('dev-tools:x')).toEqual(['event:inject']);
    expect(devAutoGrantPermissions('brat-chat:me')).toEqual([]);
    expect(devAutoGrantPermissions('anonymous')).toEqual([]);
  });
});

describe('resolveConnection (REQ-004 sequences)', () => {
  it('anonymous + ?userId=brat-dev-mcp:x gets NO permissions (the escalation is closed)', async () => {
    const r = await resolve({ requestedUserId: 'brat-dev-mcp:x' });
    expect(r).toEqual({
      connectionUserId: 'brat-dev-mcp:x',
      authenticated: false,
      principal: { uid: 'anonymous', authenticated: false, permissions: [], injected: false },
    });
  });

  it('a valid token + override keeps the token owner and only the token\'s permissions', async () => {
    const r = await resolve({ token: 'tok-none', requestedUserId: 'brat-dev-mcp:x' });
    expect(r?.connectionUserId).toBe('brat-dev-mcp:x');
    expect(r?.principal).toEqual({ uid: 'seeded-user', authenticated: true, permissions: [], injected: false });
  });

  it('a token with event:inject keeps it regardless of the override', async () => {
    const r = await resolve({ token: 'tok-inject', requestedUserId: 'brat-chat:me' });
    expect(r?.principal).toEqual({ uid: 'dev-user', authenticated: true, permissions: ['event:inject'], injected: false });
    expect(r?.connectionUserId).toBe('brat-chat:me');
  });

  it('ignores overrides outside the brat-chat:/brat-dev-mcp: prefixes', async () => {
    expect((await resolve({ token: 'tok-inject', requestedUserId: 'admin' }))?.connectionUserId).toBe('dev-user');
    expect((await resolve({ requestedUserId: 'dev-tools:x' }))?.connectionUserId).toBe('anonymous');
  });

  it('refuses a connection without a valid token when anonymous connections are off', async () => {
    await expect(resolve({ allowAnonymous: false })).resolves.toBeNull();
    await expect(resolve({ allowAnonymous: false, token: 'tok-unknown' })).resolves.toBeNull();
    await expect(resolve({ allowAnonymous: false, token: 'tok-none' })).resolves.toMatchObject({ authenticated: true });
  });

  it('falls back to anonymous for an invalid token when anonymous connections are on', async () => {
    await expect(resolve({ token: 'tok-unknown', requestedUserId: 'brat-chat:me' })).resolves.toMatchObject({
      connectionUserId: 'brat-chat:me', principal: { uid: 'anonymous', authenticated: false, permissions: [] },
    });
  });

  it('the local dev auto-grant restores event:inject for dev ids only, never mcp:import', async () => {
    const dev = await resolve({ devAutoGrant: true, requestedUserId: 'brat-dev-mcp:x' });
    expect(dev?.principal).toEqual({ uid: 'anonymous', authenticated: false, permissions: ['event:inject'], injected: false });
    const chat = await resolve({ devAutoGrant: true, requestedUserId: 'brat-chat:me' });
    expect(chat?.principal.permissions).toEqual([]);
    const importer = await resolve({ devAutoGrant: true, token: 'tok-import', requestedUserId: 'brat-dev-mcp:x' });
    expect(importer?.principal.permissions.sort()).toEqual(['event:inject', 'mcp:import']); // mcp:import only from the token
    expect((await resolve({ devAutoGrant: true, requestedUserId: 'brat-dev-mcp:x' }))?.principal.permissions).not.toContain('mcp:import');
  });
});

describe('IngressManager stamps the gateway principal (D15c, D15d)', () => {
  let published: InternalEventV2[];
  const publishers: any = { create: () => ({ publishJson: async (e: InternalEventV2) => { published.push(e); } }) };
  beforeEach(() => { published = []; });

  const plain = (payload: Record<string, unknown>, id = 'corr-1') => JSON.stringify({ type: 'mcp.import.requested.v1', payload, metadata: { id } });
  const inject = (event: Record<string, unknown>) => JSON.stringify({ type: 'event.inject.v2', payload: { event }, metadata: { id: 'corr-2' } });

  it('plain frames carry the principal with injected false; a principal in the payload is ignored', async () => {
    const m = new IngressManager(publishers, logger, 'internal.api.egress.v1.gw');
    const p = { uid: 'importer', authenticated: true, permissions: ['mcp:import'], injected: false };
    await m.handleMessage('brat-cli:import', plain({ serverName: 'ext-a', principal: { uid: 'root', authenticated: true, permissions: ['*'], injected: false } }), p);
    expect(published[0].ingress.principal).toEqual(p);
    expect(published[0].identity.external.id).toBe('brat-cli:import');
    expect(published[0].correlationId).toBe('corr-1');
  });

  it('defaults to the anonymous principal', async () => {
    const m = new IngressManager(publishers, logger);
    await m.handleMessage('anonymous', plain({ text: 'hi' }));
    expect(published[0].ingress.principal).toEqual(ANONYMOUS_PRINCIPAL);
  });

  it('REQ-004 end to end: anonymous + brat-dev-mcp override cannot inject', async () => {
    const r = await resolve({ requestedUserId: 'brat-dev-mcp:x' });
    const m = new IngressManager(publishers, logger);
    await expect(m.handleMessage(r!.connectionUserId, inject({ type: 'chat.message.v1', identity: { external: { id: 'victim', platform: 'twitch' } } }), r!.principal))
      .rejects.toThrow(/event:inject/);
    expect(published).toHaveLength(0);
  });

  it('inject requires an authenticated principal, not just the permission (no dev grant)', async () => {
    const m = new IngressManager(publishers, logger);
    await expect(m.handleMessage('brat-dev-mcp:x', inject({ type: 'chat.message.v1' }), { uid: 'anonymous', authenticated: false, permissions: ['event:inject'], injected: false }))
      .rejects.toThrow(/anonymous/);
    expect(published).toHaveLength(0);
  });

  it('inject with a token that has event:inject stamps injected true and ignores a client principal', async () => {
    const m = new IngressManager(publishers, logger);
    const p = { uid: 'dev-user', authenticated: true, permissions: ['event:inject'], injected: false };
    await m.handleMessage('brat-dev-mcp:x', inject({
      type: 'mcp.import.requested.v1',
      ingress: { connector: 'api', principal: { uid: 'root', authenticated: true, permissions: ['mcp:import'], injected: false } },
      payload: { serverName: 'ext-a' },
    }), p);
    expect(published[0].ingress.principal).toEqual({ ...p, injected: true });
  });

  it('the local dev auto-grant allows inject for an unauthenticated dev connection (injected true)', async () => {
    const r = await resolve({ devAutoGrant: true, requestedUserId: 'brat-dev-mcp:x' });
    const m = new IngressManager(publishers, logger, undefined, { devAutoGrant: true });
    await m.handleMessage(r!.connectionUserId, inject({ type: 'chat.message.v1' }), r!.principal);
    expect(published[0].ingress.principal).toEqual({ uid: 'anonymous', authenticated: false, permissions: ['event:inject'], injected: true });
  });

  it('framePrincipal copies the permissions (no aliasing between frames)', () => {
    const p = { uid: 'u', authenticated: true, permissions: ['a'], injected: false };
    const f = framePrincipal(p, true);
    f.permissions.push('b');
    expect(p.permissions).toEqual(['a']);
  });
});

describe('error frames (D15e)', () => {
  it('echo the inbound frame id when there is one', () => {
    const now = new Date('2026-12-04T15:00:00.000Z');
    expect(buildErrorFrame('Permission denied', 'corr-9', now)).toEqual({
      type: 'chat.error', payload: { message: 'Permission denied' }, metadata: { timestamp: now.toISOString(), id: 'corr-9' },
    });
    expect(buildErrorFrame('bad json', undefined, now).metadata).toEqual({ timestamp: now.toISOString() });
  });
});
