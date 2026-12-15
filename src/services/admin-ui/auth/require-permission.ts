/**
 * Permission gate for module routes (Sprint 75, technical-architecture.md 6.4 and 7.1).
 * 401 `unauthenticated` without a valid credential; 403 `forbidden` with `details.uid` (so an admin can grant
 * the permission) for a caller without it; otherwise the request continues with `res.locals.principal` set.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Logger } from '../../../common/logging';
import { sendError } from '../http/errors';
import type { Principal, PrincipalResolver } from './principal';

export function requirePermission(permission: string, resolve: PrincipalResolver, logger: Logger): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const principal = await resolve(req);
      if (!principal) {
        logger.warn('admin_ui.auth.denied', { uid: 'anonymous', permission, route: req.baseUrl + req.path });
        return sendError(res, 'unauthenticated', 'Sign in to use this API');
      }
      if (!principal.permissions.includes(permission)) {
        logger.warn('admin_ui.auth.denied', { uid: principal.uid, permission, route: req.baseUrl + req.path });
        return sendError(res, 'forbidden', 'This account does not have the permission this needs', { uid: principal.uid, permission });
      }
      res.locals.principal = principal satisfies Principal;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
