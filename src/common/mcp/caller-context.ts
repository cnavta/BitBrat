/**
 * Who called an MCP tool, resource or prompt, and for which request (Sprint 384, BL-022).
 *
 * MCP clients (llm-bot, tool-orchestrator, brat fleet) send these details in the request's `_meta`. The SDK gives it to
 * a handler as `ctx.mcpReq._meta`, never inside the validated arguments. HTTP headers are the fallback.
 *
 * The caller asserts these values and nothing verifies them. Use them for logging, rate limits and finding the
 * original event. Never use them as proof of identity or to grant a permission.
 */
export interface McpCallerContext {
  userId?: string;
  userRoles?: string[];
  correlationId?: string;
  sessionId?: string;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Roles as a list: `_meta` carries an array, a header a comma-separated string. */
function roles(v: unknown): string[] | undefined {
  if (Array.isArray(v)) return v.filter((r): r is string => typeof r === 'string');
  const list = text(v)?.split(',').map((r) => r.trim()).filter(Boolean);
  return list?.length ? list : undefined;
}

/** Reads the caller's details from an MCP SDK server context. Missing details are undefined; it never throws. */
export function readMcpCallerContext(ctx: any): McpCallerContext {
  const meta = ctx?.mcpReq?._meta ?? {};
  const headers = ctx?.http?.req?.headers;
  const header = (...names: string[]): string | undefined => {
    for (const name of names) {
      const value = text(typeof headers?.get === 'function' ? headers.get(name) : headers?.[name]);
      if (value) return value;
    }
    return undefined;
  };
  return {
    userId: text(meta.userId) ?? header('x-user-id', 'x-bitbrat-user-id'),
    userRoles: roles(meta.userRoles) ?? roles(header('x-roles', 'x-bitbrat-roles')),
    correlationId: text(meta.correlationId) ?? header('x-correlation-id'),
    sessionId: text(meta.sessionId) ?? header('x-session-id'),
  };
}
