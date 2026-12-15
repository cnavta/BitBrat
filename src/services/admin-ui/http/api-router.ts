/**
 * Mounts `/api` on the Bit (Sprint 75, technical-architecture.md 6.4): no-store headers, the session route,
 * every module's routes under `/api/v1/<module id>`, a 404 envelope for anything else, and the error handler.
 */
import { Router, type Express, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from '../../../common/logging';
import { sessionSchema, type Session } from '../../../types/tool-workbench';
import type { Principal, PrincipalResolver } from '../auth/principal';
import { requirePermission } from '../auth/require-permission';
import type { AdminUiSettings } from '../config';
import type { AdminModule } from '../modules/module';
import { apiErrorHandler, apiNotFound } from './errors';

export interface ApiDeps {
  settings: AdminUiSettings;
  logger: Logger;
  modules: AdminModule[];
  /** Resolves the caller of a request; no valid credentials give null (see auth/principal.ts). */
  resolvePrincipal: PrincipalResolver;
}

/** What the session route says for a caller (or for no one). */
export function buildSession(settings: AdminUiSettings, modules: AdminModule[], principal: Principal | null): Session {
  const permissions = principal?.permissions ?? [];
  const oauthOn = !!(settings.operatorLoginSecret && settings.oauthFlowPublicUrl);
  return sessionSchema.parse({
    authenticated: principal !== null,
    ...(principal && { principal: { uid: principal.uid, displayName: principal.displayName, method: principal.method } }),
    permissions,
    environment: settings.environment,
    loginMethods: [...(oauthOn ? settings.loginProviders : []), 'token'],
    modules: modules.map((m) => ({ id: m.id, title: m.title, basePath: m.basePath, permitted: permissions.includes(m.permission) })),
  });
}

export function mountApi(app: Express, deps: ApiDeps): void {
  const { logger } = deps;

  // Every /api response, including errors and 404s.
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const started = Date.now();
    res.on('finish', () => {
      logger.debug('admin_ui.request', { route: req.path, status: res.statusCode, durationMs: Date.now() - started });
    });
    next();
  });

  const v1 = Router();
  v1.get('/session', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const principal = await deps.resolvePrincipal(req);
      res.status(200).json(buildSession(deps.settings, deps.modules, principal));
    } catch (err) {
      next(err);
    }
  });
  for (const module of deps.modules) {
    const router = Router();
    module.registerRoutes(router, { settings: deps.settings, logger });
    // Every route of a module needs the module's permission: 401 without credentials, 403 without the permission.
    // The gate runs for the whole `/api/v1/<id>` tree, so an unauthenticated caller cannot probe which routes exist.
    v1.use(`/${module.id}`, requirePermission(module.permission, deps.resolvePrincipal, logger), router);
  }
  app.use('/api/v1', v1);

  app.use('/api', apiNotFound);
  app.use('/api', apiErrorHandler(logger));
}
