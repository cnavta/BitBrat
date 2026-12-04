/**
 * brat tool import (Sprint 72, BL-011): import, refresh or remove an external MCP server's tools.
 *
 * Sends an `mcp.import.requested.v1` request as a plain api-gateway frame (the shared helper in
 * business/mcp-import-request.ts) and prints tool-orchestrator's result. The gateway URL comes from the
 * execution context (--context, as `brat chat`); the token needs the `mcp:import` permission.
 */

import { Args, Flags } from '@oclif/core';
import { BratCommand } from '../base';
import { ApiGatewayClient } from '../../dev-mcp/api-gateway-client';
import {
  DEFAULT_IMPORT_WAIT_MS,
  buildImportPayload,
  formatImportResult,
  resolveImportToken,
  sendMcpImportRequest,
  splitList,
  type ImportClientOptions,
  type ImportGatewayClient,
  type McpImportResult,
} from '../../business/mcp-import-request';

export default class ToolImport extends BratCommand {
  static description =
    'Import (or refresh, or remove) the tools of an external MCP server into tool-orchestrator. ' +
    'Requires a token with the mcp:import permission and tool.external.import.enabled on tool-orchestrator.';

  static examples = [
    '<%= config.bin %> <%= command.id %> ext-weather --url https://mcp.example.com/mcp --filter forecast,alerts',
    '<%= config.bin %> <%= command.id %> ext-weather --url https://mcp.example.com/mcp --secret-ref EXTERNAL_MCP_WEATHER_TOKEN --required-roles admin',
    '<%= config.bin %> <%= command.id %> ext-weather --remove --context staging',
  ];

  static args = {
    serverName: Args.string({ description: 'External server name (ext-<name>)', required: true }),
  };

  static flags = {
    ...BratCommand.baseFlags,
    url: Flags.string({ description: 'MCP endpoint of the external server (http/https; must be in EXTERNAL_MCP_ALLOWED_HOSTS)' }),
    transport: Flags.string({ description: 'Transport', options: ['streamable-http', 'sse'], default: 'streamable-http' }),
    filter: Flags.string({ description: 'Comma list of tool names to import (others are skipped)' }),
    'required-roles': Flags.string({ description: 'Comma list of roles a user needs to use the imported tools' }),
    'secret-ref': Flags.string({ description: 'Name of an EXTERNAL_MCP_* env var in tool-orchestrator holding the bearer token' }),
    remove: Flags.boolean({ description: 'Remove the server and all of its imported tools', default: false }),
    wait: Flags.boolean({ description: 'Wait for the result', default: true, allowNo: true }),
    timeout: Flags.integer({ description: 'How long to wait for the result (ms)', default: DEFAULT_IMPORT_WAIT_MS }),
    token: Flags.string({ description: 'API token (default: BITBRAT_API_TOKEN, .bitbrat.json, DEV_MCP_AUTH_TOKEN, BITBRAT_AUTH_TOKEN)' }),
    'gateway-url': Flags.string({ description: 'api-gateway WebSocket URL (default: the execution context gateway, as brat chat resolves it)' }),
    json: Flags.boolean({ description: 'Print the result as JSON', default: false }),
  };

  /** Test seam: how the gateway client is created. */
  protected createClient(options: ImportClientOptions): ImportGatewayClient {
    return new ApiGatewayClient({ ...options, logger: this.logger });
  }

  async run(): Promise<void> {
    const { args, flags } = await this.parse(ToolImport);
    if (!flags.remove && !flags.url) {
      this.error('--url is required unless --remove is given', { exit: 2 });
    }

    let payload;
    try {
      payload = buildImportPayload({
        serverName: args.serverName,
        url: flags.url,
        transport: flags.transport as 'streamable-http' | 'sse',
        toolFilter: splitList(flags.filter),
        requiredRoles: splitList(flags['required-roles']),
        secretRef: flags['secret-ref'],
        remove: flags.remove,
        clientSource: 'brat-cli',
        clientVersion: this.config?.version,
      });
    } catch (err) {
      this.error(err instanceof Error ? err.message : String(err), { exit: 2 });
    }

    // An explicit --gateway-url wins (like brat chat --url), e.g. through an SSH tunnel.
    const gatewayUrl = flags['gateway-url'] || this.context?.runtime?.gateway?.url;
    if (!gatewayUrl) this.error(`No api-gateway URL for context '${this.context?.name ?? 'unknown'}'`, { exit: 2 });
    const { token, source } = resolveImportToken({ flag: flags.token, rootDir: this.repoRoot });
    this.logger.debug({ gatewayUrl, tokenSource: source, serverName: args.serverName, action: payload.action }, 'Sending import request');
    if (!token) this.logger.warn({}, 'No API token found; the request will be anonymous and rejected (FORBIDDEN)');

    const result = await sendMcpImportRequest({
      gatewayUrl,
      authToken: token,
      payload,
      wait: flags.wait,
      timeoutMs: flags.timeout,
      createClient: (o) => this.createClient(o),
    });

    this.report(result, flags.json);
  }

  private report(result: McpImportResult, json: boolean): void {
    if (json) {
      this.log(JSON.stringify(
        result.status === 'completed' || result.status === 'failed'
          ? { status: result.status, correlationId: result.correlationId, ...result.payload }
          : result,
        null,
        2,
      ));
    } else {
      for (const line of formatImportResult(result)) this.log(line);
    }
    if (result.status === 'failed' || result.status === 'timeout' || result.status === 'rejected') {
      this.exit(1);
    }
  }
}
