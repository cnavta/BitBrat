/**
 * Who is calling (Sprint 75, technical-architecture.md 7.1 and 7.2).
 *
 * A request is resolved to a principal in this order:
 *  1. `Authorization: Bearer <token>`: an API token; permissions come from its `api_tokens` row.
 *  2. The `bb_admin_session` cookie: a signed session. For method `api-token` the cookie holds only the row ID
 *     of the token (its SHA-256), and permissions are read from that row on each request, so a deleted or expired
 *     token ends the session. For `oauth:twitch` and `oauth:discord` it holds the platform ID and name, and
 *     permissions are resolved on each request by the PermissionResolver (operators, then `auth_users`, cached 60 s).
 *  3. No credentials and `ADMIN_UI_DEV_AUTO_GRANT=true`: `dev:local` with every module permission.
 * An Authorization header that is present but not a valid Bearer token resolves to nobody (it is never replaced by
 * the dev grant). A session cookie that does not verify (expired, wrong signature) counts as no cookie.
 */
import type { Request } from 'express';
import type { AdminUiSettings } from '../config';
import type { AdminModule } from '../modules/module';
import { allModulePermissions } from './permissions';
import type { PermissionResolver } from './permission-resolver';
import { readSession } from './session';
import type { TokenAuthenticator } from './api-token-auth';

export interface Principal {
  /** 'twitch:12345', 'discord:9876', an api_tokens owner, or 'dev:local'. */
  uid: string;
  displayName?: string;
  method: 'oauth:twitch' | 'oauth:discord' | 'api-token' | 'dev';
  permissions: string[];
}

export type PrincipalResolver = (req: Request) => Promise<Principal | null>;

export const DEV_PRINCIPAL_UID = 'dev:local';

const BEARER = /^Bearer\s+(\S+)\s*$/i;

export function bearerToken(req: Request): string | null | undefined {
  const header = req.headers.authorization;
  if (header === undefined) return undefined; // no Authorization header at all
  const match = BEARER.exec(header);
  return match ? match[1] : null; // present but not a usable Bearer credential
}

export function createPrincipalResolver(deps: {
  settings: AdminUiSettings;
  modules: AdminModule[];
  tokens: TokenAuthenticator;
  permissions: Pick<PermissionResolver, 'resolve'>;
}): PrincipalResolver {
  const { settings, modules, tokens, permissions } = deps;
  return async (req) => {
    const bearer = bearerToken(req);
    if (bearer !== undefined) return bearer === null ? null : tokens.fromBearer(bearer);

    const session = readSession(req, settings.sessionSecret);
    if (session) {
      if (session.method === 'api-token' && session.tokenId) return tokens.fromTokenId(session.tokenId);
      if (session.method === 'oauth:twitch' || session.method === 'oauth:discord') {
        // A provider that is switched off ends the sessions it started.
        const provider = session.method.slice('oauth:'.length);
        if (!(settings.loginProviders as string[]).includes(provider)) return null;
        return {
          uid: session.uid,
          ...(session.displayName !== undefined && { displayName: session.displayName }),
          method: session.method,
          permissions: await permissions.resolve(session.uid),
        };
      }
      return null; // a session method this build cannot resolve
    }

    if (settings.devAutoGrant) {
      return { uid: DEV_PRINCIPAL_UID, method: 'dev', permissions: allModulePermissions(modules) };
    }
    return null;
  };
}
