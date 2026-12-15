/**
 * API-token authentication for admin-ui (Sprint 75, technical-architecture.md 7.2): an adapter over the shared
 * `AuthService` (src/common/auth/api-token-auth.ts, the code api-gateway uses). Permissions come only from the
 * token's own row. Fails closed: a store that cannot be read means "not authenticated", logged without the token.
 */
import type { AuthenticatedToken } from '../../../common/auth/api-token-auth';
import { hashApiToken } from '../../../common/auth/api-token-auth';
import type { Logger } from '../../../common/logging';
import type { Principal } from './principal';

/** What admin-ui needs of `AuthService`; tests pass a fake. */
export interface TokenVerifier {
  authenticate(token: string): Promise<AuthenticatedToken | null>;
  authenticateHash(hash: string): Promise<AuthenticatedToken | null>;
}

export class TokenAuthenticator {
  constructor(
    private readonly verifier: () => TokenVerifier,
    private readonly logger: Logger,
  ) {}

  /** A request carrying `Authorization: Bearer <token>`. */
  async fromBearer(token: string): Promise<Principal | null> {
    return this.resolve(() => this.verifier().authenticate(token));
  }

  /** A session that names a token by its row ID. The row is read again, so deleting it ends the session. */
  async fromTokenId(tokenId: string): Promise<Principal | null> {
    return this.resolve(() => this.verifier().authenticateHash(tokenId));
  }

  /** Validates a token entered at sign-in. Returns the principal and the row ID to put in the session. */
  async signIn(token: string): Promise<{ principal: Principal; tokenId: string } | null> {
    const principal = await this.fromBearer(token);
    return principal ? { principal, tokenId: hashApiToken(token) } : null;
  }

  private async resolve(lookup: () => Promise<AuthenticatedToken | null>): Promise<Principal | null> {
    try {
      const found = await lookup();
      return found ? { uid: found.uid, method: 'api-token', permissions: found.permissions } : null;
    } catch (err) {
      this.logger.error('admin_ui.auth.store_unavailable', { error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }
}
