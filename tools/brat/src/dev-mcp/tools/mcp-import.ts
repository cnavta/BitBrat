/**
 * Dev MCP tool `mcp.import` (Sprint 72, BL-012): import, refresh or remove an external MCP server's
 * tools in an execution context, through api-gateway (D11). Uses the shared request helper of
 * `brat tool import` (business/mcp-import-request.ts) with client.source 'dev-mcp-tool'.
 *
 * Requires a token with the `mcp:import` permission (BITBRAT_API_TOKEN, .bitbrat.json,
 * DEV_MCP_AUTH_TOKEN or BITBRAT_AUTH_TOKEN) and tool.external.import.enabled on tool-orchestrator.
 * Logs go to stderr only: stdout carries the dev MCP stdio protocol.
 */

import { z } from 'zod';
import { ApiGatewayClient } from '../api-gateway-client.js';
import { ToolDefinition } from '../types.js';
import { findRepoRoot, resolveGatewayUrl } from './messaging.js';
import {
  DEFAULT_IMPORT_WAIT_MS,
  buildImportPayload,
  formatImportResult,
  resolveImportToken,
  sendMcpImportRequest,
  type ImportClientOptions,
  type ImportGatewayClient,
} from '../../business/mcp-import-request';

/** Connection id for import requests (display/routing only, D15). */
export const MCP_IMPORT_CONNECTION_ID = 'brat-dev-mcp:mcp-import';

/** One stderr line from logger arguments; ApiGatewayClient logs pino-style (object, message). */
export function formatLogLine(args: unknown[]): string {
  const parts = args.map((a) => {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.message;
    try {
      return JSON.stringify(a);
    } catch {
      return String(a);
    }
  });
  return `[mcp.import] ${parts.join(' ')}\n`;
}

const stderrLogger: any = {
  debug: () => undefined,
  info: () => undefined,
  warn: (...a: unknown[]) => process.stderr.write(formatLogLine(a)),
  error: (...a: unknown[]) => process.stderr.write(formatLogLine(a)),
};

type ClientFactory = (options: ImportClientOptions) => ImportGatewayClient;
const defaultFactory: ClientFactory = (options) => new ApiGatewayClient({ ...options, logger: stderrLogger });
let clientFactory: ClientFactory = defaultFactory;

/** Test seam: replace (or with no argument, restore) how the gateway client is created. */
export function setMcpImportClientFactory(factory?: ClientFactory): void {
  clientFactory = factory ?? defaultFactory;
}

export const mcpImportTool: ToolDefinition = {
  name: 'mcp.import',
  description:
    'Import (or refresh, or remove) the tools of an external MCP server into tool-orchestrator via api-gateway. ' +
    'Imported tools are exposed as external.<server>.<tool>. Needs a token with the mcp:import permission.',
  inputSchema: z.object({
    context: z.string().optional().describe('Execution context (local, staging, prod). Defaults to server startup context.'),
    serverName: z.string().describe('External server name, ext-<name> (lowercase letters, digits, hyphens)'),
    url: z.string().optional().describe('MCP endpoint (http/https; must be in EXTERNAL_MCP_ALLOWED_HOSTS). Required for import.'),
    transport: z.enum(['streamable-http', 'sse']).optional().describe('Transport (default streamable-http)'),
    toolFilter: z.array(z.string()).optional().describe('Only import these tool names'),
    requiredRoles: z.array(z.string()).optional().describe('Roles a user needs to use the imported tools'),
    secretRef: z.string().optional().describe('EXTERNAL_MCP_* env var in tool-orchestrator holding the bearer token'),
    action: z.enum(['import', 'remove']).optional().describe("'import' (default) or 'remove'"),
    waitForCompletion: z.coerce.boolean().optional().describe('Wait for the result (default true)'),
    timeoutMs: z.coerce.number().optional().describe(`How long to wait (default ${DEFAULT_IMPORT_WAIT_MS} ms)`),
  }),
  handler: async (args, connection) => {
    const contextName = (connection as any)?.name || args.context || 'local';
    try {
      const payload = buildImportPayload({
        serverName: args.serverName,
        url: args.url,
        transport: args.transport,
        toolFilter: args.toolFilter,
        requiredRoles: args.requiredRoles,
        secretRef: args.secretRef,
        remove: args.action === 'remove',
        clientSource: 'dev-mcp-tool',
      });
      const gatewayUrl = await resolveGatewayUrl(contextName);
      const { token } = resolveImportToken({ rootDir: findRepoRoot() });
      const result = await sendMcpImportRequest({
        gatewayUrl,
        authToken: token,
        userId: MCP_IMPORT_CONNECTION_ID,
        payload,
        wait: args.waitForCompletion ?? true,
        timeoutMs: args.timeoutMs ?? DEFAULT_IMPORT_WAIT_MS,
        createClient: (o) => clientFactory(o),
      });
      const body = result.status === 'completed' || result.status === 'failed'
        ? { status: result.status, correlationId: result.correlationId, context: contextName, ...result.payload }
        : { ...result, context: contextName };
      return {
        content: [
          { type: 'text' as const, text: formatImportResult(result).join('\n') },
          { type: 'text' as const, text: JSON.stringify(body, null, 2) },
        ],
        ...(result.status !== 'completed' && result.status !== 'sent' && { isError: true }),
      };
    } catch (error) {
      return {
        content: [{ type: 'text' as const, text: `mcp.import failed: ${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
  },
};

export const mcpImportTools: ToolDefinition[] = [mcpImportTool];
