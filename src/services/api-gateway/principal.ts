/**
 * api-gateway connection identity (Sprint 72, BL-019, D15).
 *
 * Two different things used to be one `userId`:
 * - the PRINCIPAL: who authenticated (the bearer token's owner) and what that token may do. Used for
 *   every authorization decision and stamped on every published event as `ingress.principal`.
 * - the CONNECTION id: the routing and display id. `?userId=brat-chat:*|brat-dev-mcp:*` may set it
 *   (brat chat naming, reply routing), but it NEVER changes the principal or its permissions.
 *
 * REQ-004 showed why: an anonymous client could connect with `?userId=brat-dev-mcp:x` and receive
 * `event:inject` through the prefix auto-grant, then inject events with any identity.
 */

import type { IngressPrincipal } from '../../types/events';
import { devAutoGrantPermissions, type AuthenticatedToken } from './auth';

/** Prefixes a client may choose for its connection (routing/display) id. */
export const USER_ID_OVERRIDE_PREFIXES = ['brat-chat:', 'brat-dev-mcp:'] as const;

export const ANONYMOUS_UID = 'anonymous';

export interface ResolveConnectionOptions {
  /** Bearer token from the Authorization header, if any. */
  token?: string;
  /** `?userId=` from the upgrade URL, if any. */
  requestedUserId?: string | null;
  /** API_GATEWAY_ALLOW_ANONYMOUS_WS. */
  allowAnonymous: boolean;
  /** API_GATEWAY_DEV_AUTO_GRANT (local only): restores the Sprint 39 event:inject dev grant. */
  devAutoGrant: boolean;
  authenticate: (token: string) => Promise<AuthenticatedToken | null>;
}

export interface ConnectionResolution {
  /** Routing/display id (connection map key, identity.external.id of plain frames). */
  connectionUserId: string;
  /** Gateway-owned principal; `injected` is set per frame by IngressManager. */
  principal: IngressPrincipal;
  /** True when the token was valid. */
  authenticated: boolean;
}

/**
 * Resolves a WebSocket upgrade. Returns null when the connection must be refused (no valid token and
 * anonymous connections are not allowed).
 */
export async function resolveConnection(opts: ResolveConnectionOptions): Promise<ConnectionResolution | null> {
  const auth = opts.token ? await opts.authenticate(opts.token) : null;
  if (!auth && !opts.allowAnonymous) return null;

  const uid = auth?.uid ?? ANONYMOUS_UID;
  let connectionUserId = uid;
  const requested = opts.requestedUserId;
  if (requested && USER_ID_OVERRIDE_PREFIXES.some((p) => requested.startsWith(p))) {
    connectionUserId = requested;
  }

  const permissions = new Set(auth?.permissions ?? []);
  if (opts.devAutoGrant) {
    for (const p of devAutoGrantPermissions(connectionUserId)) permissions.add(p);
  }

  return {
    connectionUserId,
    authenticated: !!auth,
    principal: { uid, authenticated: !!auth, permissions: [...permissions], injected: false },
  };
}

/** The principal of a frame from this connection; `injected` marks event.inject.v2 frames. */
export function framePrincipal(principal: IngressPrincipal, injected: boolean): IngressPrincipal {
  return { uid: principal.uid, authenticated: principal.authenticated, permissions: [...principal.permissions], injected };
}

/** Principal used when a caller provides none (anonymous, no permissions). */
export const ANONYMOUS_PRINCIPAL: IngressPrincipal = Object.freeze({
  uid: ANONYMOUS_UID, authenticated: false, permissions: [], injected: false,
}) as IngressPrincipal;
