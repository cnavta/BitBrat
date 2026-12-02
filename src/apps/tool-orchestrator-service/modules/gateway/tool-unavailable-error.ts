/**
 * ToolUnavailableError (Sprint 71, BL-008)
 *
 * Thrown by ToolGateway.execute when tool.status.enforcement.enabled is on and the tool's status means
 * it cannot work (source Bit stopped, deprecated, disabled). No MCP call is made. The message is written
 * for the LLM that called the tool (what happened, what to do instead); `code`, `toolStatus` and
 * `reason` are for programs (REST status mapping, metrics error categories, logs).
 */

import type { ToolStatus } from '../types';
import type { ToolUnavailableCode } from '../lifecycle/tool-status-policy';

export class ToolUnavailableError extends Error {
  readonly name = 'ToolUnavailableError';

  constructor(
    readonly toolId: string,
    readonly code: ToolUnavailableCode,
    readonly toolStatus: ToolStatus,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    Object.setPrototypeOf(this, ToolUnavailableError.prototype);
  }
}

/** Duck-typed check (works across module copies and after structured cloning of the fields). */
export function isToolUnavailableError(err: unknown): err is ToolUnavailableError {
  return err instanceof ToolUnavailableError
    || (!!err && typeof err === 'object' && (err as { name?: unknown }).name === 'ToolUnavailableError'
      && typeof (err as { code?: unknown }).code === 'string');
}
