/**
 * External MCP import requests through api-gateway (Sprint 72, BL-011; decisions D1, D11).
 *
 * Shared by `brat tool import` and the dev MCP `mcp.import` tool. A request is a PLAIN gateway frame
 *   { type: 'mcp.import.requested.v1', payload: McpImportRequestPayloadV1, metadata: { id: correlationId } }
 * sent over /ws/v1 (never event.inject.v2, which tool-orchestrator rejects). api-gateway stamps the
 * token's principal; event-router's `mcp-import-request` rule routes it to tool-orchestrator; the
 * outcome comes back to this connection as a frame with metadata.id = correlationId and the
 * mcp.import.completed.v1 / mcp.import.failed.v1 payload. There is no direct bus access.
 *
 * Authorization is the token's `mcp:import` permission (D16). Anonymous connections get FORBIDDEN.
 */

import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import {
  MCP_IMPORT_REQUESTED_TYPE,
  isMcpImportCompletedPayloadV1,
  isMcpImportFailedPayloadV1,
  validateMcpImportRequestPayload,
  type McpImportClientSource,
  type McpImportCompletedPayloadV1,
  type McpImportFailedPayloadV1,
  type McpImportRequestPayloadV1,
  type McpImportTransport,
} from '../../../../src/types/events';

/** The ApiGatewayClient surface this helper uses (injectable for tests). */
export interface ImportGatewayClient {
  /** ApiGatewayClient is an EventEmitter; an 'error' event without a listener would crash the process. */
  on?(event: 'error', listener: (err: Error) => void): unknown;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sendMessage(options: {
    type: string;
    payload: Record<string, any>;
    metadata?: { id?: string };
    waitForResponse?: boolean;
    timeoutMs?: number;
  }): Promise<any>;
}

export interface ImportClientOptions {
  gatewayUrl: string;
  authToken?: string;
  userId?: string;
}

export type McpImportResult =
  | { status: 'completed'; correlationId: string; payload: McpImportCompletedPayloadV1 }
  | { status: 'failed'; correlationId: string; payload: McpImportFailedPayloadV1 }
  | { status: 'sent'; correlationId: string }
  | { status: 'timeout'; correlationId: string; message: string }
  | { status: 'rejected'; correlationId: string; message: string };

export const DEFAULT_IMPORT_WAIT_MS = 45_000;

/** Why a wait can time out, printed with the timeout so the user knows where to look. */
export const IMPORT_TIMEOUT_HINT =
  'No reply. Check that tool-orchestrator runs with ENABLE_EXTERNAL_MCP_IMPORT=true, that event-router has ' +
  "the 'mcp-import-request' routing rule, and that the request reached api-gateway (tool-orchestrator " +
  'logs mcp_import.received with this correlationId).';

export interface BuildImportPayloadInput {
  serverName: string;
  url?: string;
  transport?: McpImportTransport;
  toolFilter?: string[];
  requiredRoles?: string[];
  secretRef?: string;
  remove?: boolean;
  clientSource: McpImportClientSource;
  clientVersion?: string;
}

/**
 * Builds and validates a D1 request payload. Throws with the validation reason, so a malformed
 * request never leaves the client.
 */
export function buildImportPayload(input: BuildImportPayloadInput): McpImportRequestPayloadV1 {
  const payload: Record<string, unknown> = input.remove
    ? { action: 'remove', serverName: input.serverName }
    : {
        action: 'import',
        serverName: input.serverName,
        transport: input.transport ?? 'streamable-http',
        url: input.url,
        ...(input.secretRef && { auth: { type: 'bearer', secretRef: input.secretRef } }),
        ...((input.toolFilter?.length || input.requiredRoles?.length) && {
          options: {
            ...(input.toolFilter?.length && { toolFilter: input.toolFilter }),
            ...(input.requiredRoles?.length && { requiredRoles: input.requiredRoles }),
          },
        }),
      };
  payload.client = { source: input.clientSource, ...(input.clientVersion && { version: input.clientVersion }) };
  const checked = validateMcpImportRequestPayload(payload);
  if (!checked.ok) throw new Error(`Invalid import request: ${checked.reason}`);
  return checked.value;
}

/** Splits a comma list flag value ("a, b,,c") into trimmed non-empty entries. */
export function splitList(value?: string): string[] | undefined {
  if (value === undefined) return undefined;
  const items = value.split(',').map((s) => s.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

export interface TokenSources {
  flag?: string;
  env?: Record<string, string | undefined>;
  rootDir?: string;
}

/**
 * API token (D11): --token > BITBRAT_API_TOKEN > .bitbrat.json (apiToken|token) > DEV_MCP_AUTH_TOKEN /
 * BITBRAT_AUTH_TOKEN. Returns the source name too, never logs the value. Used by `mcp.import` (api-gateway) and,
 * since Sprint 75, by the `tools.*` tools (admin-ui); the token's own `api_tokens.permissions` decide what it may do.
 */
export function resolveApiToken(sources: TokenSources): { token?: string; source: string } {
  const env = sources.env ?? process.env;
  if (sources.flag) return { token: sources.flag, source: '--token' };
  if (env.BITBRAT_API_TOKEN) return { token: env.BITBRAT_API_TOKEN, source: 'BITBRAT_API_TOKEN' };
  if (sources.rootDir) {
    const configPath = path.join(sources.rootDir, '.bitbrat.json');
    try {
      if (fs.existsSync(configPath)) {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const token = config.apiToken || config.token;
        if (typeof token === 'string' && token) return { token, source: '.bitbrat.json' };
      }
    } catch {
      // unreadable config: fall through
    }
  }
  if (env.DEV_MCP_AUTH_TOKEN) return { token: env.DEV_MCP_AUTH_TOKEN, source: 'DEV_MCP_AUTH_TOKEN' };
  if (env.BITBRAT_AUTH_TOKEN) return { token: env.BITBRAT_AUTH_TOKEN, source: 'BITBRAT_AUTH_TOKEN' };
  return { source: 'none' };
}

/** The Sprint 72 name of {@link resolveApiToken}, kept for existing callers. */
export const resolveImportToken = resolveApiToken;

export interface SendImportOptions extends ImportClientOptions {
  payload: McpImportRequestPayloadV1;
  correlationId?: string;
  wait?: boolean;
  timeoutMs?: number;
  createClient: (options: ImportClientOptions) => ImportGatewayClient;
}

/** The outcome payload from a reply frame (api-gateway adds `channel` to the payload; dropped here). */
function outcomeFrom(reply: any): { completed?: McpImportCompletedPayloadV1; failed?: McpImportFailedPayloadV1 } {
  const raw = reply?.payload;
  if (!raw || typeof raw !== 'object') return {};
  const { channel: _channel, ...payload } = raw as Record<string, unknown>;
  if (isMcpImportFailedPayloadV1(payload)) return { failed: payload };
  if (isMcpImportCompletedPayloadV1(payload)) return { completed: payload };
  return {};
}

/** Sends one import request and (by default) waits for its correlated outcome. Always disconnects. */
export async function sendMcpImportRequest(options: SendImportOptions): Promise<McpImportResult> {
  const correlationId = options.correlationId ?? randomUUID();
  const client = options.createClient({ gatewayUrl: options.gatewayUrl, authToken: options.authToken, userId: options.userId });
  // Errors surface through connect()/sendMessage(); the listener only keeps the emitter from throwing
  // (found in the Sprint 72 staging E2E: an unreachable gateway crashed `brat tool import`).
  client.on?.('error', () => undefined);
  try {
    await client.connect();
  } catch (err) {
    return {
      status: 'rejected',
      correlationId,
      message: `could not connect to api-gateway at ${options.gatewayUrl}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  try {
    const wait = options.wait !== false;
    let reply: any;
    try {
      reply = await client.sendMessage({
        type: MCP_IMPORT_REQUESTED_TYPE,
        payload: options.payload as unknown as Record<string, any>,
        metadata: { id: correlationId },
        waitForResponse: wait,
        timeoutMs: options.timeoutMs ?? DEFAULT_IMPORT_WAIT_MS,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/timeout/i.test(message)) return { status: 'timeout', correlationId, message: `${message}. ${IMPORT_TIMEOUT_HINT}` };
      return { status: 'rejected', correlationId, message };
    }
    if (!wait) return { status: 'sent', correlationId };
    const { completed, failed } = outcomeFrom(reply);
    if (failed) return { status: 'failed', correlationId, payload: failed };
    if (completed) return { status: 'completed', correlationId, payload: completed };
    return { status: 'rejected', correlationId, message: `unexpected reply of type ${String(reply?.type)}` };
  } finally {
    await client.disconnect().catch(() => undefined);
  }
}

/** Plain-text lines for a result (used by the CLI and the dev MCP tool). */
export function formatImportResult(result: McpImportResult): string[] {
  switch (result.status) {
    case 'sent':
      return [`Import request sent (correlationId ${result.correlationId}); not waiting for the result.`];
    case 'timeout':
    case 'rejected':
      return [`Import request ${result.status} (correlationId ${result.correlationId}): ${result.message}`];
    case 'failed':
      return [
        `${result.payload.action === 'remove' ? 'Removal' : 'Import'} of ${result.payload.serverName || '(no server)'} failed: ` +
          `${result.payload.error.code}: ${result.payload.error.message}`,
        `correlationId ${result.correlationId}`,
      ];
    case 'completed': {
      const p = result.payload;
      const width = Math.max(4, ...p.tools.map((t) => t.name.length));
      const lines = [
        `${p.action === 'remove' ? 'Removed' : 'Imported'} ${p.serverName}: ${p.summary.registered} registered, ` +
          `${p.summary.updated} updated, ${p.summary.skipped} skipped, ${p.summary.removed} removed`,
      ];
      for (const t of p.tools) {
        lines.push(`  ${t.name.padEnd(width)}  ${t.status.padEnd(10)}  ${t.exposedName ?? ''}${t.reason ? `${t.exposedName ? '  ' : ''}(${t.reason})` : ''}`.trimEnd());
      }
      lines.push(`correlationId ${result.correlationId}`);
      return lines;
    }
  }
}
