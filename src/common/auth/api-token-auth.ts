import { Firestore } from 'firebase-admin/firestore';
import crypto from 'crypto';
import { Logger } from '../logging';
import type { IDocumentStore } from '../persistence/interfaces';

/**
 * API token authentication (moved from src/services/api-gateway/auth.ts in Sprint 75, BL-013, so admin-ui and
 * api-gateway share one implementation; the old path re-exports everything here).
 */
export interface TokenInfo {
  token_hash: string;
  uid: string;
  expires_at?: Date | null;
  created_at: Date;
  last_used_at?: Date | null;
  permissions?: string[];
}

// =============================================================================
// API Token Store Abstraction
// =============================================================================

/**
 * Interface for API token storage operations.
 * Supports both Firestore and PostgreSQL via IDocumentStore.
 */
export interface IApiTokenStore {
  /**
   * Get token info by hash.
   * @param hash - Token hash
   * @returns TokenInfo or null if not found
   */
  getToken(hash: string): Promise<TokenInfo | null>;

  /**
   * Update last_used_at timestamp for a token (fire-and-forget).
   * @param hash - Token hash
   */
  updateLastUsed(hash: string): Promise<void>;
}

/**
 * Firestore-based API token store implementation.
 */
export class FirestoreApiTokenStore implements IApiTokenStore {
  constructor(
    private readonly firestore: Firestore,
    private readonly logger: Logger,
    private readonly collectionPath = 'gateways/api/tokens'
  ) {}

  async getToken(hash: string): Promise<TokenInfo | null> {
    try {
      const tokenDoc = await this.firestore.collection(this.collectionPath).doc(hash).get();

      if (!tokenDoc.exists) {
        return null;
      }

      const data = tokenDoc.data();
      if (!data) return null;

      return {
        token_hash: hash,
        uid: data.uid || data.user_id || data.userId,
        expires_at: data.expires_at ? data.expires_at.toDate() : null,
        created_at: data.created_at ? data.created_at.toDate() : new Date(),
        last_used_at: data.last_used_at ? data.last_used_at.toDate() : null,
        permissions: data.permissions || [],
      };
    } catch (err: any) {
      this.logger.error('firestore.api_token.get_error', { error: err.message, hash: hash.substring(0, 8) });
      return null;
    }
  }

  async updateLastUsed(hash: string): Promise<void> {
    try {
      await this.firestore.collection(this.collectionPath).doc(hash).update({
        last_used_at: new Date()
      });
    } catch (err: any) {
      this.logger.error('firestore.api_token.update_error', { error: err.message, hash: hash.substring(0, 8) });
    }
  }
}

/**
 * PostgreSQL-based API token store implementation via IDocumentStore.
 *
 * Note: Uses both IDocumentStore (for data column) and optional direct SQL access
 * (for permissions column) to support Sprint 39 permission model.
 */
export class DocumentStoreApiTokenStore implements IApiTokenStore {
  private pool?: any; // pg.Pool for direct SQL access to permissions column

  constructor(
    private readonly store: IDocumentStore,
    private readonly logger: Logger,
    private readonly tableName = 'api_tokens',
    pool?: any  // Optional: pg.Pool for direct SQL access
  ) {
    this.pool = pool;
  }

  async getToken(hash: string): Promise<TokenInfo | null> {
    try {
      // If we have direct pool access, query both data and permissions columns
      if (this.pool) {
        const result = await this.pool.query(
          `SELECT data, permissions FROM ${this.tableName} WHERE id = $1`,
          [hash]
        );

        if (result.rows.length === 0) {
          return null;
        }

        const row = result.rows[0];
        const doc = row.data;
        const permissions = row.permissions || [];

        return {
          token_hash: hash,
          uid: doc.uid || doc.user_id || doc.userId,
          expires_at: doc.expires_at ? new Date(doc.expires_at) : null,
          created_at: doc.created_at ? new Date(doc.created_at) : new Date(),
          last_used_at: doc.last_used_at ? new Date(doc.last_used_at) : null,
          permissions: Array.isArray(permissions) ? permissions : [],
        };
      }

      // Fallback: Use IDocumentStore (permissions in data column)
      const doc = await this.store.get(this.tableName, hash);

      if (!doc) {
        return null;
      }

      return {
        token_hash: hash,
        uid: doc.uid || doc.user_id || doc.userId,
        expires_at: doc.expires_at ? new Date(doc.expires_at) : null,
        created_at: doc.created_at ? new Date(doc.created_at) : new Date(),
        last_used_at: doc.last_used_at ? new Date(doc.last_used_at) : null,
        permissions: doc.permissions || [],
      };
    } catch (err: any) {
      this.logger.error('postgres.api_token.get_error', { error: err.message, hash: hash.substring(0, 8) });
      return null;
    }
  }

  async updateLastUsed(hash: string): Promise<void> {
    try {
      const doc = await this.store.get(this.tableName, hash);
      if (doc) {
        await this.store.set(this.tableName, hash, {
          ...doc,
          last_used_at: new Date().toISOString()
        });
      }
    } catch (err: any) {
      this.logger.error('postgres.api_token.update_error', { error: err.message, hash: hash.substring(0, 8) });
    }
  }
}

/**
 * Factory function to create API token store based on backend detection.
 *
 * @param dbOrStore - Firestore instance or IDocumentStore (optional, will use getFirestore() if not provided)
 * @param logger - Logger instance
 * @param collectionOrTable - Collection path (Firestore) or table name (PostgreSQL)
 * @param pool - Optional pg.Pool for direct SQL access (Sprint 39 permissions support)
 * @returns IApiTokenStore implementation
 */
export function createApiTokenStore(
  dbOrStore: any,
  logger: Logger,
  collectionOrTable?: string,
  pool?: any
): IApiTokenStore {
  // Check if Firestore instance (has collection() method)
  if (dbOrStore && typeof dbOrStore.collection === 'function') {
    return new FirestoreApiTokenStore(dbOrStore, logger, collectionOrTable || 'gateways/api/tokens');
  }

  // Check if IDocumentStore instance
  if (dbOrStore && typeof dbOrStore.get === 'function' && typeof dbOrStore.set === 'function') {
    return new DocumentStoreApiTokenStore(dbOrStore, logger, collectionOrTable || 'api_tokens', pool);
  }

  // Fallback to Firestore (legacy, deprecated - default is PostgreSQL via factory.ts)
  const { getFirestore } = require('../firebase');
  return new FirestoreApiTokenStore(getFirestore(), logger, collectionOrTable || 'gateways/api/tokens');
}

/** SHA-256 of a token, hex: the `api_tokens` row ID. */
export function hashApiToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** A validated bearer token: its owner and its own permissions (api_tokens.permissions). */
export interface AuthenticatedToken {
  uid: string;
  permissions: string[];
}

export class AuthService {
  private cache: Map<string, { uid: string; permissions: string[]; expires_at?: Date | null }> = new Map();
  private readonly CACHE_TTL_MS: number;

  constructor(
    dbOrStore: Firestore | IDocumentStore,
    private readonly logger: Logger,
    pool?: any,  // Optional: pg.Pool so token lookups also read the permissions column
    /** `cacheTtlMs`: how long a validated token is remembered (default 5 minutes; 0 = no caching). */
    options: { cacheTtlMs?: number } = {}
  ) {
    this.CACHE_TTL_MS = options.cacheTtlMs ?? 5 * 60 * 1000;
    // Create token store based on backend type
    this.tokenStore = createApiTokenStore(dbOrStore, logger, undefined, pool);
  }

  private tokenStore: IApiTokenStore;

  /**
   * Validates a bearer token and returns its owner and permissions (Sprint 72, D15).
   * 1. Hashes the token using SHA-256.
   * 2. Checks the local cache (owner and permissions are cached together).
   * 3. Otherwise queries storage; an unknown, expired or ownerless token is rejected.
   * 4. Updates the cache and last_used_at.
   *
   * Permissions come ONLY from the token row. There is no lookup by user id and no grant by
   * user-id prefix (both let a client obtain permissions it was never given, REQ-004).
   */
  public async authenticate(token: string): Promise<AuthenticatedToken | null> {
    if (!token) return null;
    return this.authenticateHash(hashApiToken(token));
  }

  /**
   * Same as authenticate, for a caller that holds the token's hash (the api_tokens row ID) and not the token.
   * admin-ui sessions carry the hash, so a deleted or expired row ends the session (Sprint 75, BL-013).
   */
  public async authenticateHash(hash: string): Promise<AuthenticatedToken | null> {
    if (!hash) return null;

    const cached = this.cache.get(hash);
    if (cached) {
      if (cached.expires_at && cached.expires_at.getTime() < Date.now()) {
        this.cache.delete(hash);
        this.logger.warn('auth.token_expired.cache', { hash: hash.substring(0, 8) });
        return null;
      }
      return { uid: cached.uid, permissions: [...cached.permissions] };
    }

    try {
      const tokenInfo = await this.tokenStore.getToken(hash);

      if (!tokenInfo) {
        this.logger.warn('auth.token_not_found', { hash: hash.substring(0, 8) });
        return null;
      }

      const { uid, expires_at } = tokenInfo;
      if (!uid) {
        this.logger.warn('auth.token_missing_owner', { hash: hash.substring(0, 8) });
        return null;
      }

      if (expires_at && expires_at.getTime() < Date.now()) {
        this.logger.warn('auth.token_expired.db', { uid, hash: hash.substring(0, 8) });
        return null;
      }

      const permissions = Array.isArray(tokenInfo.permissions)
        ? tokenInfo.permissions.filter((p): p is string => typeof p === 'string' && p.length > 0)
        : [];

      if (this.CACHE_TTL_MS > 0) {
        this.cache.set(hash, { uid, permissions, expires_at });
        setTimeout(() => this.cache.delete(hash), this.CACHE_TTL_MS).unref?.();
      }

      // Async update last_used_at (fire-and-forget)
      this.tokenStore.updateLastUsed(hash).catch(err => {
        this.logger.error('auth.update_last_used_failed', { error: err.message, uid });
      });

      return { uid, permissions: [...permissions] };
    } catch (err: any) {
      this.logger.error('auth.validate_token_error', { error: err.message });
      return null;
    }
  }

  /** Validates a bearer token and returns its owner (see authenticate). */
  public async validateToken(token: string): Promise<string | null> {
    return (await this.authenticate(token))?.uid ?? null;
  }
}
