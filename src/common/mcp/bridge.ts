import { BitBratTool, BitBratResource, BitBratPrompt } from '../../types/tools';
import { jsonSchema } from 'ai';
import { Client } from "@modelcontextprotocol/client";
import { McpStatsCollector } from './stats-collector';
import { ProxyInvoker, ProxyInvokerOptions } from './proxy-invoker';
import { normalizeError } from './error-utils';

export class McpBridge {
  constructor(
    private client: Client,
    private serverName: string,
    private stats?: McpStatsCollector,
    private invoker?: ProxyInvoker,
    private invokerOptions?: ProxyInvokerOptions
  ) {}

  /**
   * Platform (`bit.*`) tools are identical on every Bit, so a flat `mcp:<toolName>` id collides
   * across the fleet (last-writer-wins). For these we qualify the discovery id with the origin
   * Bit name (the registry key / `toolPrefix`) as `mcp:<bit>/<toolName>` so a fleet client can both
   * enumerate WHICH Bit owns WHICH `bit.*` tool and invoke it unambiguously (TA §4.2, Option A).
   * Domain tools already carry distinct names and are left unqualified (no behavior change).
   */
  private isPlatformToolName(name: string): boolean {
    return name === 'bit' || name.startsWith('bit.');
  }

  /** Build the (possibly Bit-qualified) discovery id for a tool name. */
  qualifyToolId(name: string): string {
    // If the tool name already has a prefix (mcp: or internal:), don't add another one
    if (name.startsWith('mcp:') || name.startsWith('internal:')) {
      return name;
    }
    return this.isPlatformToolName(name) ? `mcp:${this.serverName}/${name}` : `mcp:${name}`;
  }

  /**
   * @param external Sprint 72: set for tools of an imported external server (kind 'external'); the result
   *   carries `external.remoteName` so the registry adapter can write the external row identity (D5).
   */
  translateTool(
    mcpTool: { name: string; description?: string; inputSchema: any; scopes?: string[] },
    requiredRoles?: string[],
    external?: { lastImport?: NonNullable<BitBratTool['external']>['lastImport'] },
  ): BitBratTool {
    const toolId = this.qualifyToolId(mcpTool.name);

    // Defensive: Ensure inputSchema is an object and has a valid type
    let schema = mcpTool.inputSchema;
    if (!schema || typeof schema !== 'object') {
      schema = { type: 'object', properties: {} };
    } else if (schema.type === 'None') {
      // MCP Python servers sometimes output type: "None" for empty parameters
      schema = { ...schema, type: 'object' };
      if (!schema.properties) schema.properties = {};
    }

    return {
      id: toolId,
      source: 'mcp',
      displayName: mcpTool.name,
      description: mcpTool.description,
      // Use jsonSchema helper from AI SDK to support raw JSON Schema
      inputSchema: jsonSchema(schema),
      requiredRoles,
      originServer: this.serverName,
      scopes: mcpTool.scopes,
      ...(external && { external: { remoteName: mcpTool.name, ...(external.lastImport && { lastImport: external.lastImport }) } }),
      execute: async (args: any, context: any) => {
        const start = Date.now();
        let error = false;
        let responseSize = 0;
        try {
          // HOTFIX 4: Build _meta conditionally - don't include undefined modelId
          const meta: any = context ? {
            userRoles: context.userRoles,
            userId: context.userId,
            correlationId: context.correlationId,
            sessionId: context.sessionId,
          } : undefined;

          // Only include modelId if it exists (don't send undefined)
          if (context?.modelId) {
            meta.modelId = context.modelId;
          }

          const result = this.invoker
            ? await this.invoker.invoke(this.serverName, mcpTool.name, args, this.client, context, this.invokerOptions)
            : await this.client.callTool({
                name: mcpTool.name,
                arguments: args,
                _meta: meta
              } as any);

          if (result.isError) {
            error = true;
            throw new Error(`MCP Tool Error: ${JSON.stringify(result.content)}`);
          }

          // Return the first text content or a summary of the content
          const content = result.content as any[];
          const textParts = content
            .filter((c: any) => c.type === 'text')
            .map((c: any) => c.text);

          if (textParts.length > 0) {
            const response = textParts.join('\n').trim();
            if (response.length > 0) {
              responseSize = Buffer.byteLength(response, 'utf8');
              return response;
            }
          }

          // Fallback: If no text content (or only empty text parts), return the whole content object so it gets logged in prompt_logs
          const fallback = result.content;
          responseSize = Buffer.byteLength(JSON.stringify(fallback), 'utf8');
          return fallback;
        } catch (e) {
          error = true;
          // Unwrap recursively nested "MCP error -32603: MCP error -32603: ..." messages
          // that occur when errors propagate through multiple MCP layers (especially stdio)
          throw normalizeError(e);
        } finally {
          const duration = Date.now() - start;
          if (this.stats) {
            this.stats.recordCall(this.serverName, toolId, duration, error, responseSize);
          }
        }
      },
    };
  }

  /**
   * Translates an MCP resource definition into a BitBratResource.
   */
  translateResource(mcpResource: { uri: string; name: string; description?: string; mimeType?: string }, requiredRoles?: string[]): BitBratResource {
    return {
      uri: mcpResource.uri,
      name: mcpResource.name,
      description: mcpResource.description,
      mimeType: mcpResource.mimeType,
      source: 'mcp',
      requiredRoles,
      originServer: this.serverName,
      read: async (context?: any) => {
        if (this.invoker) {
          return await this.invoker.invokeResource(this.serverName, mcpResource.uri, this.client, context, this.invokerOptions);
        }
        return await this.client.readResource({
          uri: mcpResource.uri,
          _meta: context ? {
            userRoles: context.userRoles,
            userId: context.userId,
            correlationId: context.correlationId,
            sessionId: context.sessionId,
            modelId: context.modelId,
          } : undefined
        } as any);
      }
    };
  }

  /**
   * Translates an MCP prompt definition into a BitBratPrompt.
   */
  translatePrompt(mcpPrompt: { name: string; description?: string; arguments?: any[] }, requiredRoles?: string[]): BitBratPrompt {
    return {
      id: `mcp:${mcpPrompt.name}`,
      name: mcpPrompt.name,
      description: mcpPrompt.description,
      arguments: mcpPrompt.arguments,
      source: 'mcp',
      requiredRoles,
      originServer: this.serverName,
      get: async (args: Record<string, string>, context?: any) => {
        if (this.invoker) {
          return await this.invoker.invokePrompt(this.serverName, mcpPrompt.name, args, this.client, context, this.invokerOptions);
        }
        return await this.client.getPrompt({
          name: mcpPrompt.name,
          arguments: args,
          _meta: context ? {
            userRoles: context.userRoles,
            userId: context.userId,
            correlationId: context.correlationId,
            sessionId: context.sessionId,
            modelId: context.modelId,
          } : undefined
        } as any);
      }
    };
  }
}
