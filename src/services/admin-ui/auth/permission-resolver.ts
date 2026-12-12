/**
 * What a signed-in human may do (Sprint 75, technical-architecture.md 7.5, human decisions H12 and H13).
 *
 * Resolved per request from the platform ID and cached for 60 seconds per ID, so a revoked grant or a ban shows up
 * within a minute:
 *  1. `ADMIN_UI_OPERATORS` lists platform IDs that get every module permission. This is the bootstrap path and needs no
 *     database row.
 *  2. Otherwise the person's `auth_users` row is READ (never created or changed): status `banned` gives nothing; each
 *     role is mapped through `ADMIN_UI_ROLE_PERMISSIONS` (default `{"admin":["tool:inspect"]}`).
 *  3. No row and not listed: authenticated with no permissions (the web application then shows their platform ID).
 * A store that cannot be read gives no permissions and is not cached, so the next request tries again.
 */
import type { Logger } from '../../../common/logging';
import type { AuthUserDoc } from '../../auth/user-repo';
import type { AdminUiSettings } from '../config';
import type { AdminModule } from '../modules/module';
import { allModulePermissions } from './permissions';

/** What admin-ui needs of `UserRepo`: one read. Tests pass a fake. */
export interface UserLookup {
  getById(id: string): Promise<Pick<AuthUserDoc, 'roles' | 'status'> | null>;
}

export interface PermissionResolverDeps {
  settings: Pick<AdminUiSettings, 'operators' | 'rolePermissions'>;
  modules: AdminModule[];
  /** Called on every lookup, so the document store can be created late (resources start after the constructor). */
  users: () => UserLookup;
  logger: Logger;
  ttlMs?: number;
  /** Epoch milliseconds. */
  now?: () => number;
  /** Bound on remembered IDs (every person who completes a provider sign-in can add one). */
  maxEntries?: number;
}

export const PERMISSION_CACHE_TTL_MS = 60_000;

export class PermissionResolver {
  private readonly cache = new Map<string, { permissions: string[]; until: number }>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(private readonly deps: PermissionResolverDeps) {
    this.ttlMs = deps.ttlMs ?? PERMISSION_CACHE_TTL_MS;
    this.now = deps.now ?? Date.now;
    this.maxEntries = deps.maxEntries ?? 1000;
  }

  async resolve(uid: string): Promise<string[]> {
    const { settings, modules, logger } = this.deps;
    if (settings.operators.includes(uid)) return allModulePermissions(modules);

    const now = this.now();
    const hit = this.cache.get(uid);
    if (hit && hit.until > now) return [...hit.permissions];

    let user: Awaited<ReturnType<UserLookup['getById']>>;
    try {
      user = await this.deps.users().getById(uid);
    } catch (err) {
      logger.error('admin_ui.auth.users_unavailable', { uid, error: err instanceof Error ? err.message : String(err) });
      return [];
    }

    const permissions = this.permissionsOf(user);
    this.remember(uid, permissions, now);
    return [...permissions];
  }

  private permissionsOf(user: Awaited<ReturnType<UserLookup['getById']>>): string[] {
    if (!user) return [];
    if (typeof user.status === 'string' && user.status.toLowerCase() === 'banned') return [];
    const granted = new Set<string>();
    const map = this.deps.settings.rolePermissions;
    for (const role of Array.isArray(user.roles) ? user.roles : []) {
      if (typeof role !== 'string' || !Object.prototype.hasOwnProperty.call(map, role)) continue;
      for (const permission of map[role]) granted.add(permission);
    }
    return [...granted];
  }

  private remember(uid: string, permissions: string[], now: number): void {
    if (this.ttlMs <= 0) return;
    if (this.cache.size >= this.maxEntries) {
      for (const [id, entry] of this.cache) if (entry.until <= now) this.cache.delete(id);
      // Still full: drop the oldest entries (a Map keeps insertion order).
      for (const id of this.cache.keys()) {
        if (this.cache.size < this.maxEntries) break;
        this.cache.delete(id);
      }
    }
    this.cache.set(uid, { permissions, until: now + this.ttlMs });
  }
}
