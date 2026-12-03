/**
 * Error categorization for tool execution metrics (Sprint 71, BL-010).
 * Messages are the real ones thrown by ToolGateway / the MCP SDK (see tool-gateway.ts).
 */
import { categorizeError, ERROR_CATEGORIES } from '../error-categorizer';
import { ToolUnavailableError } from '../../gateway/tool-unavailable-error';

describe('categorizeError (BL-010)', () => {
  it.each([
    // status gate and connection problems
    ['status gate refusal', new ToolUnavailableError('mcp:a', 'TOOL_SOURCE_STOPPED', 'deprecated', 'r', "Tool 'mcp:a' is temporarily unavailable"), 'tool_unavailable'],
    ['no MCP client', new Error('MCP client not found for server: utility'), 'tool_unavailable'],
    ['manager missing', new Error('MCP client manager not configured'), 'tool_unavailable'],
    ['transport closed', new Error('Not connected'), 'tool_unavailable'],
    // tool reported failure (wins over words inside its own text)
    ['MCP tool error', new Error('MCP Tool Error: [{"type":"text","text":"boom"}]'), 'tool_error'],
    ['MCP tool error mentioning timeout', new Error('MCP Tool Error: [{"type":"text","text":"upstream timeout"}]'), 'tool_error'],
    ['MCP tool error mentioning not found', new Error('MCP Tool Error: [{"type":"text","text":"user not found"}]'), 'tool_error'],
    // RBAC/auth
    ['RBAC denial', new Error('Access denied: user lacks required role admin'), 'permission_denied'],
    ['HTTP 403', new Error('Request failed with status 403'), 'permission_denied'],
    // timeouts
    ['gateway timeout', new Error('Tool execution timeout: 30000ms'), 'timeout'],
    ['abort', Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }), 'timeout'],
    ['MCP request timeout', new Error('MCP error -32001: Request timed out'), 'timeout'],
    // network
    ['connection refused', new Error('connect ECONNREFUSED 10.0.0.5:3000'), 'network'],
    ['socket hang up', new Error('socket hang up'), 'network'],
    ['fetch failed', new Error('fetch failed'), 'network'],
    // schema
    ['invalid params', new Error('MCP error -32602: Invalid arguments for tool get_time'), 'schema_validation'],
    ['zod', Object.assign(new Error('[{"code":"invalid_type"}]'), { name: 'ZodError' }), 'schema_validation'],
    // not found
    ['tool not found', new Error('Tool not found: mcp:nope'), 'not_found'],
    ['method not found', new Error('MCP error -32601: Method not found'), 'not_found'],
    ['internal handler missing', new Error('Internal tool handler not found: agent.x'), 'not_found'],
    // unknown
    ['plain error', new Error('something odd'), 'unknown'],
    ['string', 'weird', 'unknown'],
    ['undefined', undefined, 'unknown'],
  ])('%s -> %s', (_label, err, expected) => {
    expect(categorizeError(err)).toBe(expected);
  });

  it('only returns declared categories', () => {
    for (const msg of ['x', 'timeout', 'ECONNRESET', 'denied', 'not found', 'schema']) {
      expect(ERROR_CATEGORIES).toContain(categorizeError(new Error(msg)));
    }
  });
});
