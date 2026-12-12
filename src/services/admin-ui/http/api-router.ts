/**
 * Mounts `/api` on the Bit (Sprint 75, technical-architecture.md 6.4): no-store headers, the session route,
 * every module's routes under `/api/v1/<module id>`, a 404 envelope for anything else, and the error handler.
 */
import { Router, type Express, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from '../../../common/logging';
import { sessionSchema, type Session } from '../../../types/tool-workbench';
import type { Principal } from '../auth/principal';
import type { AdminUiSettings } from '../config';
import type { AdminModule } from '../modules/module';
import { apiErrorHandler, apiNotFound } from './errors';

export interface ApiDeps {
  settings: AdminUiSettings;
  logger: Logger;
  modules: AdminModule[];
  /** Resolves the caller of a request; no credentials give null. Replaced by BL-013. */
  resolvePrincipal?: (req: Request) => Promise<Principal | null>;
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
      const principal = deps.resolvePrincipal ? await deps.resolvePrincipal(req) : null;
      res.status(200).json(buildSession(deps.settings, deps.modules, principal));
    } catch (err) {
      next(err);
    }
  });
  for (const module of deps.modules) {
    const router = Router();
    module.registerRoutes(router, { settings: deps.settings, logger });
    v1.use(`/${module.id}`, router);
  }
  app.use('/api/v1', v1);

  app.use('/api', apiNotFound);
  app.use('/api', apiErrorHandler(logger));
}
