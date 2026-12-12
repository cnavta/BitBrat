/**
 * Error envelope of the admin-ui API (Sprint 75, technical-architecture.md 6.4):
 * `{ "error": { "code", "message", "details"? } }`.
 */
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { Logger } from '../../../common/logging';
import type { ApiError as ApiErrorBody } from '../../../types/tool-workbench';

export type ApiErrorCode = ApiErrorBody['error']['code'];

export const ERROR_STATUS: Record<ApiErrorCode, number> = {
  unauthenticated: 401,
  forbidden: 403,
  invalid_request: 400,
  environment_mismatch: 409,
  not_found: 404,
  catalog_unavailable: 503,
  upstream_unavailable: 503,
  internal_error: 500,
};

/** Thrown by route code; the error handler turns it into the envelope. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function errorEnvelope(code: ApiErrorCode, message: string, details?: unknown): ApiErrorBody {
  return { error: { code, message, ...(details !== undefined && { details }) } };
}

export function sendError(res: Response, code: ApiErrorCode, message: string, details?: unknown): void {
  res.status(ERROR_STATUS[code]).json(errorEnvelope(code, message, details));
}

/** Unknown path under `/api`. */
export function apiNotFound(_req: Request, res: Response): void {
  sendError(res, 'not_found', 'No such API route');
}

/** Express error middleware for `/api`: ApiError and validation errors keep their meaning; the rest is generic. */
export function apiErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) return sendError(res, err.code, err.message, err.details);
    if (err instanceof ZodError) {
      return sendError(res, 'invalid_request', 'The query is not valid', err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    }
    // Malformed JSON bodies and the like carry a status from body-parser.
    const status = (err as { status?: number })?.status;
    if (status === 400) return sendError(res, 'invalid_request', 'The request could not be read');
    // Never put the message, a stack or request content in the response; the log has them.
    logger.error('admin_ui.unexpected_error', {
      route: req.path,
      error: err instanceof Error ? err.message : String(err),
    });
    return sendError(res, 'internal_error', 'Unexpected error');
  };
}
