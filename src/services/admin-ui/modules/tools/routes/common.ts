/**
 * Pieces every route of the tools module shares (Sprint 75, technical-architecture.md 6.4).
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';
import type { AdminUiSettings } from '../../../config';
import type { Principal } from '../../../auth/principal';
import { ApiError } from '../../../http/errors';
import { parseConfigRef, parseEndpointRef, type ConfigRef, type EndpointRef } from '../../../../../common/tool-discovery/references';
import type { ResolvedConfiguration } from '../../../../../types/tool-workbench';

/** Wraps an async route so a rejection reaches the error handler. */
export function route(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

/** Validates the query. A failure throws a ZodError, which the error handler answers as 400 `invalid_request`. */
export function parseQuery<S extends z.ZodType>(schema: S, req: Request): z.output<S> {
  return schema.parse(req.query);
}

/**
 * `env`, when given, must name this server's environment: a link made on staging must not answer from another
 * environment and look right.
 */
export function assertEnvironment(settings: AdminUiSettings, env: string | undefined): void {
  if (env !== undefined && env !== settings.environment) {
    throw new ApiError('environment_mismatch', `This server serves the "${settings.environment}" environment`, { environment: settings.environment });
  }
}

/** Who is calling; set by the permission gate that runs in front of every module route. */
export function callerOf(res: Response): { uid: string } {
  const principal = res.locals.principal as Principal | undefined;
  if (!principal) throw new Error('route reached without a principal');
  return { uid: principal.uid };
}

/** A configuration reference from a query; an invalid one is a 400 that names the parameter. */
export function parseConfigParam(raw: string, field: 'a' | 'b'): ConfigRef {
  const parsed = parseConfigRef(raw);
  if (!parsed.ok) throw new ApiError('invalid_request', parsed.error, [{ path: field, message: parsed.error }]);
  return parsed.value;
}

/**
 * Sends a body after checking it against its schema. A mismatch is a bug in admin-ui and answers 500; it must not
 * go through `schema.parse`, whose ZodError the error handler would report as the caller's 400.
 */
export function sendJson(res: Response, schema: z.ZodType, body: unknown): void {
  const checked = schema.safeParse(body);
  if (!checked.success) throw new Error(`response does not match its schema: ${checked.error.issues[0]?.path.join('.')}`);
  res.status(200).json(checked.data);
}

/** The distinct endpoints of several configurations, in first-seen order: each is observed once per request. */
export function distinctEndpoints(configurations: readonly ResolvedConfiguration[]): EndpointRef[] {
  const seen = new Map<string, EndpointRef>();
  for (const configuration of configurations) {
    for (const endpoint of configuration.endpoints) {
      const parsed = parseEndpointRef(endpoint);
      if (parsed.ok && !seen.has(endpoint)) seen.set(endpoint, parsed.value);
    }
  }
  return [...seen.values()];
}
