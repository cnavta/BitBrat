/**
 * Tool Registry Interfaces
 * Sprint 57: Foundation - tool-orchestrator with Persistent Registries
 */

import {
  ToolRegistryDocument,
  ToolQueryFilters,
  HealthStatus,
} from '../types';

/**
 * MCP Tool Definition (from external MCP servers)
 */
/** Sprint 71: why a tool row was deleted (carried on internal.tool.removed.v1). */
export interface ToolRemovalContext {
  reason?: string;
  removedBy?: string;
  /** Sprint 72: 'import' for rows removed by an external server re-import or removal. */
  trigger?: 'admin' | 'dedupe' | 'discovery' | 'import';
  /** Sprint 72: the cause's correlationId (e.g. the import request), carried into tool.removed.v2. */
  correlationId?: string;
}

/** Sprint 71: notified after a tool row was deleted (only when the row existed). */
export type ToolRemovalObserver = (
  removed: { id: string; origin?: string },
  ctx: Required<Omit<ToolRemovalContext, 'correlationId'>> & Pick<ToolRemovalContext, 'correlationId'>,
) => void | Promise<void>;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: any;
}

/**
 * BitBrat Tool (from internal Bit services)
 * This matches the existing tool-gateway format
 */
export interface BitBratTool {
  id: string;
  displayName?: string;
  description?: string;
  source: 'internal' | 'mcp' | 'composition';
  originServer?: string;
  inputSchema: any;
  requiredRoles?: string[];
  scopes?: string[];
  category?: string;
}

/**
 * Tool Registry Interface
 * Manages persistent tool storage with RBAC and health tracking
 */
export interface IToolRegistry {
  // Tool CRUD operations
  registerTool(tool: ToolRegistryDocument): Promise<void>;
  getTool(id: string): Promise<ToolRegistryDocument | null>;
  queryTools(filters: ToolQueryFilters): Promise<ToolRegistryDocument[]>;
  updateTool(id: string, updates: Partial<ToolRegistryDocument>): Promise<void>;
  /**
   * Delete a tool row. `ctx` (Sprint 71) describes why, for the internal.tool.removed.v1 event;
   * defaults to an admin deletion.
   */
  deleteTool(id: string, ctx?: ToolRemovalContext): Promise<void>;

  // Deduplication
  findDuplicates(tool: ToolRegistryDocument): Promise<ToolRegistryDocument[]>;
  resolveConflict(toolId: string, preferredSource: string): Promise<void>;

  // Health tracking
  updateHealth(
    toolId: string,
    health: {
      status: HealthStatus;
      lastError?: string;
      lastInvocationAt?: string;
      lastSuccessAt?: string;
      lastErrorAt?: string;
    }
  ): Promise<void>;

  // Import pipeline
  importFromMcp(serverName: string, tools: McpToolDefinition[]): Promise<string[]>;
  importFromBit(bitName: string, tools: BitBratTool[]): Promise<string[]>;

  // Composition RBAC (Sprint 61)
  registerComposition?(
    definition: any,
    registeringModelId: string,
    userRoles: string[]
  ): Promise<void>;
}
