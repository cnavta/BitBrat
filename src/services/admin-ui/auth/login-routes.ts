/**
 * `/auth` routes of admin-ui (Sprint 75, technical-architecture.md 7.2 and 7.4).
 *
 *  POST /auth/token   { token }  turns an API token into a session cookie
 *  POST /auth/logout             clears the cookie
 *  GET  /auth/login/:provider    starts an OAuth sign-in through oauth-flow     (oauth-login.ts)
 *  GET  /auth/callback           finishes it and sets the session cookie        (oauth-login.ts)
 *
 * The two POSTs require `Content-Type: application/json`; with SameSite=Lax this stops cross-site form posts. The two
 * GETs are the browser's redirect chain. Nothing here logs a token, a cookie or an assertion.
 */
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { Logger } from '../../../common/logging';
import type { AdminUiSettings } from '../config';
import { ApiError, apiErrorHandler, sendError } from '../http/errors';
import type { TokenAuthenticator } from './api-token-auth';
import type { JtiStore } from './jti-store';
import { mountOAuthLoginRoutes } from './oauth-login';
import { clearedSessionCookie, sessionCookie } from './session';

const tokenBody = z.object({ token: z.string().min(1).max(512) });

export function mountAuthRoutes(
  app: Express,
  deps: { settings: AdminUiSettings; logger: Logger; tokens: TokenAuthenticator; jtis: JtiStore },
): void {
  const { settings, logger, tokens, jtis } = deps;

  app.use('/auth', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const requireJson = (req: Request, _res: Response, next: NextFunction) => {
    if (!req.is('application/json')) return next(new ApiError('invalid_request', 'Content-Type must be application/json'));
    return next();
  };

  app.post('/auth/token', requireJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = tokenBody.safeParse(req.body);
      if (!body.success) throw new ApiError('invalid_request', 'A token is required');
      const signedIn = await tokens.signIn(body.data.token);
      if (!signedIn) {
        logger.warn('admin_ui.auth.denied', { uid: 'anonymous', method: 'api-token', route: '/auth/token' });
        return sendError(res, 'unauthenticated', 'The token is not valid');
      }
      const { principal, tokenId } = signedIn;
      res.setHeader(
        'Set-Cookie',
        sessionCookie(req, settings.sessionSecret, settings.sessionTtlHours, { uid: principal.uid, method: 'api-token', tokenId }),
      );
      logger.info('admin_ui.auth.login', { uid: principal.uid, method: 'api-token' });
      return void res.status(200).json({ authenticated: true, uid: principal.uid });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/auth/logout', requireJson, (req: Request, res: Response) => {
    res.setHeader('Set-Cookie', clearedSessionCookie(req));
    res.status(200).json({ authenticated: false });
  });

  mountOAuthLoginRoutes(app, { settings, logger, jtis });

  // Unknown /auth paths and errors (bad JSON, validation) use the same envelope as /api.
  app.use('/auth', (_req: Request, res: Response) => sendError(res, 'not_found', 'No such route'));
  app.use('/auth', apiErrorHandler(logger));
}
