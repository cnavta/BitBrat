/**
 * Static files and single-page-application fallback (Sprint 75, technical-architecture.md 6.6).
 *
 * Serves the built web application. Without a build (`index.html` missing in the directory) the Bit still
 * starts: `GET /` returns a plain page saying so, and the API keeps working.
 * Mount order matters: this is mounted after the base class routes (`/healthz`, `/mcp`, `/_debug/*`) and after
 * `/api` and `/auth`, and its fallback never answers those prefixes.
 */
import * as fs from 'fs';
import * as path from 'path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from '../../../common/logging';

/** Paths the fallback must never answer with `index.html`. */
const RESERVED_PREFIXES = ['/api', '/auth', '/mcp', '/healthz', '/readyz', '/livez', '/_debug'];

const HTML_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

const NOT_BUILT_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>admin-ui</title></head>' +
  '<body><h1>admin-ui</h1><p>The web application is not built. The API under /api is available.</p></body></html>';

const isReserved = (p: string): boolean => RESERVED_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
const hasFileExtension = (p: string): boolean => /\.[A-Za-z0-9]+$/.test(p.slice(p.lastIndexOf('/') + 1));

export function mountStatic(app: Express, opts: { staticDir: string; logger: Logger }): { built: boolean } {
  const indexPath = path.join(opts.staticDir, 'index.html');
  const built = fs.existsSync(indexPath);

  const sendHtml = (res: Response, send: () => void): void => {
    for (const [name, value] of Object.entries(HTML_HEADERS)) res.setHeader(name, value);
    res.setHeader('Cache-Control', 'no-cache');
    send();
  };

  if (built) {
    app.use(
      express.static(opts.staticDir, {
        index: false, // index.html is sent below, with its own headers
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            // Vite writes content-hashed files under assets/.
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
  } else {
    opts.logger.warn('admin_ui.web_application_not_built', { staticDir: opts.staticDir });
  }

  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isReserved(req.path) || !req.accepts('html')) return next();
    // A request for a file (it has an extension) that express.static did not find is a 404, not the application.
    if (built && hasFileExtension(req.path)) return next();
    if (!built) return sendHtml(res, () => void res.status(200).type('html').send(NOT_BUILT_PAGE));
    // `root`, not the absolute path: `send` refuses (404) an absolute path that has a dot-directory in it, for example
    // a checkout under `.worktrees/` or a mount below `/srv/.app/`. With `root` only the part below it is checked.
    return sendHtml(res, () => res.sendFile('index.html', { root: opts.staticDir }));
  });

  return { built };
}
