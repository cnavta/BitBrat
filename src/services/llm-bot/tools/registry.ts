import { createHash } from 'crypto';
import { BitBratTool, BitBratResource, BitBratPrompt, IToolRegistry } from '../../../types/tools';

/**
 * Longest tool name the LLM provider accepts. OpenAI rejects the whole request with
 * "Invalid 'tools[n].name': string too long" above 128 characters.
 */
export const MAX_LLM_TOOL_NAME_LENGTH = 128;

export class ToolRegistry implements IToolRegistry {
  private tools: Map<string, BitBratTool> = new Map();
  private resources: Map<string, BitBratResource> = new Map();
  private prompts: Map<string, BitBratPrompt> = new Map();
  private logger?: any;

  /**
   * Set logger for trace-level debugging (Sprint 27: MCP timeout investigation)
   */
  setLogger(logger: any): void {
    this.logger = logger;
  }

  /**
   * Register a new tool in the registry.
   * If a tool with the same ID already exists, it will be overwritten.
   */
  registerTool(tool: BitBratTool): void {
    const existed = this.tools.has(tool.id);
    const beforeCount = this.tools.size;
    this.tools.set(tool.id, tool);
    const afterCount = this.tools.size;

    // Sprint 27: TRACE logging for tool registry mutations
    this.logger?.trace?.('registry.tool.registered', {
      toolId: tool.id,
      originServer: tool.originServer,
      existed,
      beforeCount,
      afterCount,
      stack: new Error().stack?.split('\n').slice(2, 5).join(' | ')
    });
  }

  /**
   * Remove a tool from the registry.
   */
  unregisterTool(id: string): void {
    const existed = this.tools.has(id);
    const beforeCount = this.tools.size;
    const tool = this.tools.get(id);
    this.tools.delete(id);
    const afterCount = this.tools.size;

    // Sprint 27: TRACE logging for tool registry mutations
    this.logger?.trace?.('registry.tool.unregistered', {
      toolId: id,
      originServer: tool?.originServer,
      existed,
      beforeCount,
      afterCount,
      stack: new Error().stack?.split('\n').slice(2, 5).join(' | ')
    });
  }

  /**
   * Returns all registered tools as a record suitable for AI SDK.
   * Uses the tool name (or ID if name is missing) as the key.
   * AI SDK expects tool names as keys in the tools object.
   */
  getTools(): Record<string, BitBratTool> {
    const record: Record<string, BitBratTool> = {};
    for (const tool of this.tools.values()) {
      // Use tool ID or some unique key. AI SDK tools often use the key as the tool name.
      // We'll use a sanitized version of the ID if it contains special characters, 
      // but generally AI SDK expects the key to be the function name.
      // MCP tools have a name property.
      const name = this.getToolName(tool);
      record[name] = tool;
    }
    return record;
  }

  /**
   * Get a specific tool by ID.
   */
  getTool(id: string): BitBratTool | undefined {
    return this.tools.get(id);
  }

  registerResource(resource: BitBratResource): void {
    this.resources.set(resource.uri, resource);
  }

  unregisterResource(uri: string): void {
    this.resources.delete(uri);
  }

  getResources(): Record<string, BitBratResource> {
    const record: Record<string, BitBratResource> = {};
    for (const resource of this.resources.values()) {
      record[resource.uri] = resource;
    }
    return record;
  }

  getResource(uri: string): BitBratResource | undefined {
    return this.resources.get(uri);
  }

  registerPrompt(prompt: BitBratPrompt): void {
    this.prompts.set(prompt.id, prompt);
  }

  unregisterPrompt(id: string): void {
    this.prompts.delete(id);
  }

  getPrompts(): Record<string, BitBratPrompt> {
    const record: Record<string, BitBratPrompt> = {};
    for (const prompt of this.prompts.values()) {
      record[prompt.id] = prompt;
    }
    return record;
  }

  getPrompt(id: string): BitBratPrompt | undefined {
    return this.prompts.get(id);
  }

  /**
   * Helper to derive a valid tool name for the AI SDK key.
   *
   * AI SDK requires tool names to match pattern ^[a-zA-Z0-9_-]+$ (no colons or dots).
   * We sanitize the tool ID for the AI SDK, but preserve the original ID in tool.id
   * for lookups and execution.
   *
   * Names longer than MAX_LLM_TOOL_NAME_LENGTH are cut and given a hash of the full id, so
   * they stay unique and stable. The provider rejects the whole request if any one name is
   * too long, so this must hold for every tool, whatever an upstream server exposes.
   *
   * Examples:
   * - mcp:obs.set_scene_item_enabled → mcp_obs_set_scene_item_enabled
   * - internal:get_bot_status → internal_get_bot_status
   */
  private getToolName(tool: BitBratTool): string {
    // Sanitize for AI SDK: replace colons and dots with underscores
    const sanitized = tool.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (sanitized.length <= MAX_LLM_TOOL_NAME_LENGTH) {
      return sanitized;
    }
    const hash = createHash('sha256').update(tool.id).digest('hex').slice(0, 8);
    return `${sanitized.slice(0, MAX_LLM_TOOL_NAME_LENGTH - hash.length - 1)}_${hash}`;
  }

  /**
   * Get a tool by its sanitized AI SDK name.
   * Maps from the sanitized name back to the original tool ID.
   */
  getToolBySanitizedName(sanitizedName: string): BitBratTool | undefined {
    // Find tool by checking if sanitized version of tool.id matches
    for (const tool of this.tools.values()) {
      if (this.getToolName(tool) === sanitizedName) {
        return tool;
      }
    }
    return undefined;
  }
}
