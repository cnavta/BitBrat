/**
 * Tool Registry Module
 * Persistent PostgreSQL-backed tool storage with RBAC and health tracking
 * Sprint 57: Foundation - tool-orchestrator with Persistent Registries
 */

import { IDocumentStore, QueryFilter } from '../../../../common/persistence/interfaces';
import { Logger } from 'pino';
import {
  ToolRegistryDocument,
  ToolQueryFilters,
  HealthStatus,
  ToolSourceMetadata,
} from '../types';
import {
  IToolRegistry,
  McpToolDefinition,
  BitBratTool,
  ToolRemovalContext,
  ToolRemovalObserver,
} from './interfaces';
import { randomUUID } from 'crypto';
import { Step, CallStep, isCallStep, CompositionDefinition } from '../../../../common/composition/types';
import { IModelRegistry } from '../models/interfaces';
import { RbacValidator } from '../gateway/rbac-validator';

const COLLECTION_NAME = 'platform_tool_registry';

/**
 * ToolRegistry implementation using PostgreSQL DocumentStore
 */
export class ToolRegistry implements IToolRegistry {
  /** Sprint 71 (BL-009): notified after each successful delete (tool lifecycle events, cache). */
  private removalObserver?: ToolRemovalObserver;

  constructor(
    private readonly store: IDocumentStore,
    private readonly logger: Logger,
    private readonly modelRegistry?: IModelRegistry,
    private readonly rbacValidator?: RbacValidator
  ) {}

  /** Sprint 71: set (or clear) the observer notified after a tool row is deleted. */
  setRemovalObserver(observer?: ToolRemovalObserver): void {
    this.removalObserver = observer;
  }

  /**
   * Register a new tool in the registry
   * Sprint 67: Auto-assigns namespaces if not provided
   */
  async registerTool(tool: ToolRegistryDocument): Promise<void> {
    this.logger.debug({ toolId: tool.id, source: tool.source }, 'tool_registry.register_tool');

    // Check for duplicates before registering
    const duplicates = await this.findDuplicates(tool);
    if (duplicates.length > 0) {
      this.logger.warn({
        toolId: tool.id,
        canonicalName: tool.canonicalName,
        existingTools: duplicates.map((t) => t.id),
      }, 'tool_registry.duplicate_detected');
      throw new Error(
        `Tool with canonical name "${tool.canonicalName}" already exists. Use resolveConflict() to merge.`
      );
    }

    // Sprint 67: Auto-assign namespaces if not provided
    if (!tool.namespaces || tool.namespaces.length === 0) {
      tool.namespaces = this.assignNamespaces(tool);
      this.logger.debug({
        toolId: tool.id,
        canonicalName: tool.canonicalName,
        namespaces: tool.namespaces,
      }, 'tool_registry.namespaces_auto_assigned');
    }

    // Sprint 67: Validate namespace paths
    this.validateNamespacePaths(tool.namespaces);

    // Register the tool
    await this.store.set(COLLECTION_NAME, tool.id, tool);

    this.logger.info({
      toolId: tool.id,
      canonicalName: tool.canonicalName,
      source: tool.source,
      namespaces: tool.namespaces,
    }, 'tool_registry.tool_registered');

    // Sprint 67: Update namespace metadata (tool counts)
    // Run asynchronously to not block registration
    setImmediate(async () => {
      try {
        if (tool.namespaces) {
          for (const ns of tool.namespaces) {
            await this.updateNamespaceToolCount(ns);
          }
        }
      } catch (err) {
        this.logger.warn({
          toolId: tool.id,
          error: err instanceof Error ? err.message : String(err),
        }, 'tool_registry.namespace_metadata_update_failed');
      }
    });
  }

  /**
   * Get a tool by ID
   */
  async getTool(id: string): Promise<ToolRegistryDocument | null> {
    this.logger.debug({ toolId: id }, 'tool_registry.get_tool');
    return await this.store.get<ToolRegistryDocument>(COLLECTION_NAME, id);
  }

  /**
   * Query tools with filters
   */
  async queryTools(filters: ToolQueryFilters): Promise<ToolRegistryDocument[]> {
    this.logger.debug({ filters }, 'tool_registry.query_tools');

    const queryFilters: QueryFilter[] = [];

    if (filters.source && filters.source.length > 0) {
      queryFilters.push({
        field: 'source',
        operator: 'in',
        value: filters.source,
      });
    }

    if (filters.status && filters.status.length > 0) {
      queryFilters.push({
        field: 'status',
        operator: 'in',
        value: filters.status,
      });
    }

    if (filters.category) {
      queryFilters.push({
        field: 'category',
        operator: '==',
        value: filters.category,
      });
    }

    if (filters.tags && filters.tags.length > 0) {
      for (const tag of filters.tags) {
        queryFilters.push({
          field: 'tags',
          operator: 'array-contains',
          value: tag,
        });
      }
    }

    // Sprint 67: Filter by namespaces (array-overlap)
    if (filters.namespaceFilter && filters.namespaceFilter.length > 0) {
      queryFilters.push({
        field: 'namespaces',
        operator: 'array-overlap',
        value: filters.namespaceFilter,
      });
    }

    const tools = await this.store.query<ToolRegistryDocument>(COLLECTION_NAME, {
      filters: queryFilters.length > 0 ? queryFilters : undefined,
    });

    // Apply RBAC filtering if requested (post-query filtering for complex JSONB queries)
    let filteredTools = tools;
    if (filters.rbacFilter) {
      filteredTools = this.applyRbacFilter(tools, filters.rbacFilter);
    }

    this.logger.debug({
      totalFound: tools.length,
      afterRbacFilter: filteredTools.length,
    }, 'tool_registry.query_tools_result');

    return filteredTools;
  }

  /**
   * Query tools that exist in ANY of the specified namespaces (exact match).
   * Uses DocumentStore array-overlap operator from Sprint 67.
   *
   * Sprint 68: Dynamic MCP Endpoint Routing (Task 2.1.1)
   *
   * @param namespaces - Array of exact namespace paths (e.g., ['platform/admin', 'domain/creative'])
   * @returns Tools that belong to at least one of the specified namespaces
   *
   * @example
   * ```typescript
   * // Get tools in platform/admin OR domain/creative namespaces
   * const tools = await registry.queryToolsByNamespaces(['platform/admin', 'domain/creative']);
   * ```
   */
  async queryToolsByNamespaces(namespaces: string[]): Promise<ToolRegistryDocument[]> {
    if (!namespaces || namespaces.length === 0) {
      // Empty array = all tools (fallback for backward compatibility)
      this.logger.debug({
        fallback: 'all tools',
      }, 'tool_registry.query_by_namespaces_empty');
      return this.queryTools({});
    }

    // Use DocumentStore interface with array-overlap operator (Sprint 67)
    const tools = await this.store.query<ToolRegistryDocument>(COLLECTION_NAME, {
      filters: [{
        field: 'namespaces',
        operator: 'array-overlap',
        value: namespaces
      }]
    });

    this.logger.debug({
      namespaces,
      toolCount: tools.length,
    }, 'tool_registry.query_by_namespaces');

    return tools;
  }

  /**
   * Query tools in namespaces matching prefix (includes sub-namespaces).
   * Uses DocumentStore array-prefix-match operator from Sprint 67.
   *
   * Sprint 68: Dynamic MCP Endpoint Routing (Task 2.1.2)
   *
   * @param prefixes - Array of namespace prefixes (e.g., ['platform', 'domain/creative'])
   * @returns Tools in matching namespaces and all sub-namespaces
   *
   * @example
   * ```typescript
   * // Get tools in 'platform' and ALL sub-namespaces
   * const tools = await registry.queryToolsByNamespacePrefix(['platform']);
   * // Returns tools in: 'platform', 'platform/admin', 'platform/config', etc.
   * ```
   */
  async queryToolsByNamespacePrefix(prefixes: string[]): Promise<ToolRegistryDocument[]> {
    if (!prefixes || prefixes.length === 0) {
      // Empty array = all tools (fallback for backward compatibility)
      this.logger.debug({
        fallback: 'all tools',
      }, 'tool_registry.query_by_namespace_prefix_empty');
      return this.queryTools({});
    }

    // For multiple prefixes, query each and merge results
    const toolSets = await Promise.all(
      prefixes.map(prefix =>
        this.store.query<ToolRegistryDocument>(COLLECTION_NAME, {
          filters: [{
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: prefix
          }]
        })
      )
    );

    // Merge results and deduplicate by tool ID
    const toolMap = new Map<string, ToolRegistryDocument>();
    for (const tools of toolSets) {
      for (const tool of tools) {
        toolMap.set(tool.id, tool);
      }
    }

    const tools = Array.from(toolMap.values());

    this.logger.debug({
      prefixes,
      toolCount: tools.length,
    }, 'tool_registry.query_by_namespace_prefix');

    return tools;
  }

  /**
   * Update a tool's metadata
   */
  async updateTool(
    id: string,
    updates: Partial<ToolRegistryDocument>
  ): Promise<void> {
    this.logger.debug({ toolId: id, updates }, 'tool_registry.update_tool');

    const existing = await this.getTool(id);
    if (!existing) {
      throw new Error(`Tool not found: ${id}`);
    }

    // Update timestamp
    updates.lastUpdatedAt = new Date();

    await this.store.set(COLLECTION_NAME, id, updates, true); // merge=true

    this.logger.info({ toolId: id }, 'tool_registry.tool_updated');
  }

  /**
   * Delete a tool from the registry
   */
  async deleteTool(id: string, ctx?: ToolRemovalContext): Promise<void> {
    this.logger.debug({ toolId: id }, 'tool_registry.delete_tool');
    // Read first only when someone listens: the event carries the origin, and a missing row emits nothing.
    const existing = this.removalObserver
      ? await this.store.get<ToolRegistryDocument>(COLLECTION_NAME, id).catch(() => null)
      : null;
    await this.store.delete(COLLECTION_NAME, id);
    this.logger.info({ toolId: id }, 'tool_registry.tool_deleted');

    if (this.removalObserver && existing) {
      try {
        await this.removalObserver(
          { id, origin: existing.sourceMetadata?.mcpServer?.name },
          {
            reason: ctx?.reason ?? 'deleted',
            removedBy: ctx?.removedBy ?? 'tool-orchestrator',
            trigger: ctx?.trigger ?? 'admin',
            ...(ctx?.correlationId && { correlationId: ctx.correlationId }),
          },
        );
      } catch (err) {
        // Fail-open: the delete already succeeded.
        this.logger.warn({ toolId: id, error: err instanceof Error ? err.message : String(err) }, 'tool_registry.removal_observer_failed');
      }
    }
  }

  /**
   * Find duplicate tools by canonical name
   */
  async findDuplicates(tool: ToolRegistryDocument): Promise<ToolRegistryDocument[]> {
    const allTools = await this.store.getAll<ToolRegistryDocument>(COLLECTION_NAME);
    return allTools.filter(
      (t) => t.canonicalName === tool.canonicalName && t.id !== tool.id
    );
  }

  /**
   * Resolve duplicate conflict by selecting preferred source
   */
  async resolveConflict(toolId: string, preferredSource: string): Promise<void> {
    this.logger.info({
      toolId,
      preferredSource,
    }, 'tool_registry.resolve_conflict');

    const tool = await this.getTool(toolId);
    if (!tool) {
      throw new Error(`Tool not found: ${toolId}`);
    }

    // Find duplicates
    const duplicates = await this.findDuplicates(tool);

    // Delete tools from non-preferred sources
    for (const duplicate of duplicates) {
      if (duplicate.source !== preferredSource) {
        await this.deleteTool(duplicate.id, {
          trigger: 'dedupe', removedBy: 'tool-orchestrator', reason: `duplicate of ${toolId} (preferred source: ${preferredSource})`,
        });
        this.logger.info({
          deletedToolId: duplicate.id,
          deletedSource: duplicate.source,
        }, 'tool_registry.conflict_resolved_deleted');
      }
    }

    // If current tool is not from preferred source, also delete it
    if (tool.source !== preferredSource) {
      await this.deleteTool(tool.id, {
        trigger: 'dedupe', removedBy: 'tool-orchestrator', reason: `duplicate resolved in favour of source ${preferredSource}`,
      });
      this.logger.info({
        deletedToolId: tool.id,
        deletedSource: tool.source,
      }, 'tool_registry.conflict_resolved_deleted_original');
    }
  }

  /**
   * Update tool health status
   */
  async updateHealth(
    toolId: string,
    health: {
      status: HealthStatus;
      lastError?: string;
      lastInvocationAt?: string;
      lastSuccessAt?: string;
      lastErrorAt?: string;
    }
  ): Promise<void> {
    this.logger.debug({ toolId, health }, 'tool_registry.update_health');

    const tool = await this.getTool(toolId);
    if (!tool) {
      this.logger.warn({ toolId }, 'tool_registry.update_health_tool_not_found');
      return;
    }

    await this.updateTool(toolId, {
      health: {
        status: health.status,
        lastError: health.lastError,
        lastErrorAt: health.lastErrorAt ? new Date(health.lastErrorAt) : undefined,
        lastInvocationAt: health.lastInvocationAt
          ? new Date(health.lastInvocationAt)
          : undefined,
        lastSuccessAt: health.lastSuccessAt
          ? new Date(health.lastSuccessAt)
          : undefined,
        consecutiveFailures:
          health.status === 'healthy'
            ? 0
            : (tool.health.consecutiveFailures || 0) + 1,
      },
      lastHealthCheckAt: new Date(),
    });

    this.logger.info({
      toolId,
      status: health.status,
    }, 'tool_registry.health_updated');
  }

  /**
   * Import tools from MCP server
   */
  async importFromMcp(
    serverName: string,
    tools: McpToolDefinition[]
  ): Promise<string[]> {
    this.logger.info({
      serverName,
      toolCount: tools.length,
    }, 'tool_registry.import_from_mcp');

    const importedIds: string[] = [];

    for (const mcpTool of tools) {
      const toolDoc: ToolRegistryDocument = {
        id: `mcp.${serverName}.${mcpTool.name}`,
        canonicalName: mcpTool.name,
        description: mcpTool.description,
        source: 'mcp',
        sourceMetadata: {
          mcpServer: { name: serverName },
        },
        inputSchema: mcpTool.inputSchema,
        rbac: {
          userRoles: { required: [], denied: [] },
          modelRoles: { required: [], denied: [] },
          modelTiers: { allowed: [], denied: [] },
        },
        config: {
          timeoutMs: 30000,
          retryPolicy: { maxAttempts: 3, backoffMs: 1000 },
        },
        health: { status: 'healthy' },
        status: 'active',
        tags: ['mcp', serverName],
        relatedTools: [],
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      try {
        // Check if tool already exists
        const existing = await this.getTool(toolDoc.id);
        if (existing) {
          // Update existing tool (Sprint 66: Include RBAC to fix NULL rbac issue)
          await this.updateTool(toolDoc.id, {
            description: toolDoc.description,
            inputSchema: toolDoc.inputSchema,
            rbac: toolDoc.rbac, // FIX: Include RBAC in update to prevent NULL persistence
            lastUpdatedAt: new Date(),
          });
          this.logger.debug({
            toolId: toolDoc.id,
          }, 'tool_registry.import_mcp_updated');
        } else {
          // Register new tool
          await this.store.set(COLLECTION_NAME, toolDoc.id, toolDoc);
          this.logger.debug({
            toolId: toolDoc.id,
          }, 'tool_registry.import_mcp_registered');
        }
        importedIds.push(toolDoc.id);
      } catch (err) {
        this.logger.error({
          toolId: toolDoc.id,
          error: err instanceof Error ? err.message : String(err),
        }, 'tool_registry.import_mcp_failed');
      }
    }

    this.logger.info({
      serverName,
      imported: importedIds.length,
      total: tools.length,
    }, 'tool_registry.import_from_mcp_complete');

    return importedIds;
  }

  /**
   * Import tools from Bit service (tool-gateway)
   */
  async importFromBit(bitName: string, tools: BitBratTool[]): Promise<string[]> {
    this.logger.info({
      bitName,
      toolCount: tools.length,
    }, 'tool_registry.import_from_bit');

    const importedIds: string[] = [];

    for (const bitTool of tools) {
      const sourceMetadata: ToolSourceMetadata =
        bitTool.source === 'mcp' && bitTool.originServer
          ? { mcpServer: { name: bitTool.originServer } }
          : { bit: { name: bitName } };

      // Sprint 68: Sanitize tool ID to MCP-compliant format
      // Replace invalid characters (:, /) with dots (.)
      // Example: "mcp:scheduler/bit.health" → "mcp.scheduler.bit.health"
      const sanitizedId = bitTool.id.replace(/[:\/]/g, '.');

      // Sprint 68: Extract clean canonical name from tool ID
      // Remove MCP prefix and namespace/server prefixes to get base tool name
      // Examples:
      //   "mcp:scheduler/bit.health" → "bit.health"
      //   "mcp:start_story" → "start_story"
      //   "mcp:domain.storytelling.start_story" → "start_story"
      //   "composition.my_comp" → "my_comp"
      let canonicalName: string;
      if (bitTool.source === 'mcp') {
        // For MCP tools, extract last component after removing mcp: prefix
        const withoutMcpPrefix = sanitizedId.replace(/^mcp[.:]/, '');
        const parts = withoutMcpPrefix.split('.');

        // Look for a component that looks like a tool name (contains underscore or starts with bit.)
        // If found, take everything from that point onwards
        const toolNameIndex = parts.findIndex(p =>
          p.includes('_') || p.startsWith('bit.') || p === 'get' || p === 'list' || p === 'create'
        );

        if (toolNameIndex >= 0) {
          canonicalName = parts.slice(toolNameIndex).join('.');
        } else {
          // Fallback: take last component
          canonicalName = parts[parts.length - 1];
        }
      } else if (bitTool.source === 'composition') {
        // For compositions, remove composition prefix
        canonicalName = sanitizedId.replace(/^composition\./, '');
      } else {
        // For internal tools, use as-is
        canonicalName = sanitizedId;
      }

      // Sprint 68: Clean namespace array (remove slashes, deduplicate)
      // Extract namespace from originServer and ID structure
      let namespaces: string[] = [];
      if (bitTool.source === 'mcp' && bitTool.originServer) {
        // Use originServer as primary namespace component
        namespaces.push(bitTool.originServer);
      }

      // Additional namespaces can be derived from ID structure
      // For now, keep it simple with just the origin server

      const toolDoc: ToolRegistryDocument = {
        id: sanitizedId,
        canonicalName,
        description: bitTool.description || '',
        source: bitTool.source,
        sourceMetadata,
        inputSchema: bitTool.inputSchema,
        namespaces, // Sprint 68: Clean namespace array
        rbac: {
          userRoles: {
            required: bitTool.requiredRoles || [],
            denied: [],
          },
          modelRoles: { required: [], denied: [] }, // Populated in Sprint 58
          modelTiers: { allowed: [], denied: [] },
        },
        config: {
          timeoutMs: 30000,
          retryPolicy: { maxAttempts: 3, backoffMs: 1000 },
        },
        health: { status: 'healthy' },
        status: 'active',
        tags: bitTool.scopes || [],
        category: bitTool.category || 'general',
        relatedTools: [],
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      try {
        // Sprint 68: Check for existing tool with either sanitized or legacy ID
        // This handles migration from old IDs (mcp:scheduler/bit.health) to new (mcp.scheduler.bit.health)
        let existing = await this.getTool(sanitizedId);

        // If not found with sanitized ID, check with original unsanitized ID
        if (!existing && bitTool.id !== sanitizedId) {
          existing = await this.getTool(bitTool.id);
          if (existing) {
            // Legacy tool found - migrate to sanitized ID by deleting old and creating new
            await this.deleteTool(bitTool.id, {
              trigger: 'discovery', removedBy: 'tool-orchestrator', reason: `legacy id migrated to ${sanitizedId}`,
            });
            this.logger.debug({
              oldId: bitTool.id,
              newId: sanitizedId,
            }, 'tool_registry.import_bit_id_migrated');
            existing = null; // Force registration with new ID
          }
        }

        if (existing) {
          // Update existing tool (Sprint 66: Include RBAC to fix NULL rbac issue)
          await this.updateTool(sanitizedId, {
            description: toolDoc.description,
            source: toolDoc.source,
            sourceMetadata: toolDoc.sourceMetadata,
            inputSchema: toolDoc.inputSchema,
            rbac: toolDoc.rbac, // FIX: Include RBAC in update to prevent NULL persistence
            category: toolDoc.category,
            tags: toolDoc.tags,
            lastUpdatedAt: new Date(),
          });
          this.logger.debug({
            toolId: sanitizedId,
          }, 'tool_registry.import_bit_updated');
        } else {
          // Register new tool
          await this.store.set(COLLECTION_NAME, sanitizedId, toolDoc);
          this.logger.debug({
            toolId: sanitizedId,
          }, 'tool_registry.import_bit_registered');
        }
        importedIds.push(sanitizedId);
      } catch (err) {
        this.logger.error({
          toolId: sanitizedId,
          error: err instanceof Error ? err.message : String(err),
        }, 'tool_registry.import_bit_failed');
      }
    }

    this.logger.info({
      bitName,
      imported: importedIds.length,
      total: tools.length,
    }, 'tool_registry.import_from_bit_complete');

    return importedIds;
  }

  /**
   * Register a composition with RBAC validation
   *
   * Sprint 61: Composition RBAC + Validation (T1.2)
   *
   * Validates that the registering model has access to ALL constituent tools
   * before storing the composition. This prevents users from creating compositions
   * that escalate privileges or access tools they shouldn't.
   *
   * @param definition - Composition definition to register
   * @param registeringModelId - ID of the model registering the composition
   * @param userRoles - Roles of the user registering the composition
   * @throws Error if model lacks access to any constituent tool
   * @throws Error if modelRegistry or rbacValidator not available
   *
   * @example
   * ```typescript
   * await toolRegistry.registerComposition(
   *   compositionDef,
   *   'gpt-4',
   *   ['user', 'admin']
   * );
   * ```
   */
  async registerComposition(
    definition: CompositionDefinition,
    registeringModelId: string,
    userRoles: string[]
  ): Promise<void> {
    // Validate dependencies are available
    if (!this.modelRegistry || !this.rbacValidator) {
      throw new Error(
        'ToolRegistry not configured for composition RBAC validation. ' +
        'ModelRegistry and RbacValidator required.'
      );
    }

    const compositionId = definition.metadata.name;

    this.logger.info({
      compositionId,
      registeringModelId,
      userRoles,
      stepCount: definition.spec.steps.length,
    }, 'tool_registry.register_composition_start');

    // Step 1: Extract all tool IDs from composition steps (including nested compositions)
    const toolIds = await this.extractToolIds(definition.spec.steps);

    this.logger.debug({
      compositionId,
      toolCount: toolIds.length,
      toolIds,
    }, 'tool_registry.register_composition_extracted_tools');

    // Step 2: Get the registering model
    const registeringModel = await this.modelRegistry.getModel(registeringModelId);
    if (!registeringModel) {
      this.logger.warn({
        compositionId,
        registeringModelId,
      }, 'tool_registry.register_composition_model_not_found');

      throw new Error(
        `Registering model not found: ${registeringModelId}. ` +
        `Cannot validate composition RBAC.`
      );
    }

    // Step 3: Validate model has access to ALL constituent tools
    for (const toolId of toolIds) {
      const tool = await this.getTool(toolId);

      if (!tool) {
        this.logger.warn({
          compositionId,
          toolId,
          registeringModelId,
        }, 'tool_registry.register_composition_tool_not_found');

        throw new Error(
          `Constituent tool not found: ${toolId}. ` +
          `Cannot register composition ${compositionId}.`
        );
      }

      // Validate RBAC
      const rbacResult = this.rbacValidator.validateToolAccess(
        tool,
        userRoles,
        registeringModel
      );

      if (!rbacResult.allowed) {
        this.logger.warn({
          compositionId,
          toolId,
          registeringModelId,
          reason: rbacResult.reason,
          details: rbacResult.details,
        }, 'tool_registry.register_composition_rbac_denied');

        throw new Error(
          `Model ${registeringModelId} lacks access to tool ${toolId}: ${rbacResult.reason}. ` +
          `Details: ${rbacResult.details}. ` +
          `Composition registration denied.`
        );
      }

      this.logger.debug({
        compositionId,
        toolId,
        registeringModelId,
      }, 'tool_registry.register_composition_tool_access_validated');
    }

    // Step 4: Calculate inherited RBAC from constituent tools
    // NOTE: Implementation in T3.1 (calculateInheritedRbac)
    const inheritedRbac = await this.calculateInheritedRbac(toolIds);

    // Step 5: Create composition tool document
    const compositionTool: ToolRegistryDocument = {
      id: compositionId,
      canonicalName: definition.metadata.name,
      description: definition.metadata.description || '',
      source: 'composition',
      sourceMetadata: {
        composition: {
          toolIds, // Store flattened list of all constituent tools
          strategy: 'sequential', // Default strategy
        },
      },
      inputSchema: definition.spec.inputSchema,
      outputSchema: definition.spec.outputSchema,
      rbac: inheritedRbac, // Inherited from constituent tools
      config: {
        timeoutMs: 60000, // Default: 60 seconds
        retryPolicy: { maxAttempts: 3, backoffMs: 1000 },
      },
      health: { status: 'healthy' },
      status: 'active',
      tags: ['composition', ...(Object.keys(definition.metadata.labels || {}))],
      category: definition.metadata.labels?.category || 'composition',
      relatedTools: toolIds, // For discoverability
      importedAt: new Date(),
      lastUpdatedAt: new Date(),
    };

    // Step 6: Store composition in registry
    await this.store.set(COLLECTION_NAME, compositionId, compositionTool);

    this.logger.info({
      compositionId,
      registeringModelId,
      constituentToolCount: toolIds.length,
      constituentTools: toolIds,
      inheritedRbac,
    }, 'tool_registry.register_composition_success');
  }

  /**
   * Calculate inherited RBAC from constituent tools
   *
   * Sprint 61: Composition RBAC + Validation (T3.1)
   *
   * Returns most restrictive RBAC configuration by combining constituent tools' RBAC.
   *
   * Inheritance Rules:
   * - RULE 1: Union of user required roles (composition needs ALL)
   * - RULE 2: Union of user denied roles (if ANY tool denies, composition denies)
   * - RULE 3: Union of model required roles
   * - RULE 4: Union of model denied roles
   * - RULE 5: Intersection of allowed tiers (most restrictive)
   * - RULE 6: Union of denied tiers (if ANY tool denies, composition denies)
   * - RULE 7: Highest trust threshold across all tools (most restrictive)
   *
   * @param toolIds - Array of constituent tool IDs
   * @returns Inherited RBAC configuration
   */
  private async calculateInheritedRbac(toolIds: string[]): Promise<any> {
    // Fetch all constituent tools
    const tools = await Promise.all(
      toolIds.map(id => this.getTool(id))
    );

    // Validate all tools found
    const missing = tools
      .map((t, i) => (t === null ? toolIds[i] : null))
      .filter(t => t !== null);

    if (missing.length > 0) {
      throw new Error(`Constituent tools not found: ${missing.join(', ')}`);
    }

    // Filter out nulls (TypeScript type refinement)
    const validTools = tools.filter(t => t !== null) as ToolRegistryDocument[];

    this.logger.debug({
      toolCount: validTools.length,
      toolIds,
    }, 'tool_registry.calculate_inherited_rbac_start');

    // RULE 1: Union of user required roles (composition needs ALL)
    const userRequiredRoles = [
      ...new Set(validTools.flatMap(t => t.rbac.userRoles.required))
    ];

    // RULE 2: Union of user denied roles
    const userDeniedRoles = [
      ...new Set(validTools.flatMap(t => t.rbac.userRoles.denied))
    ];

    // RULE 3: Union of model required roles
    const modelRequiredRoles = [
      ...new Set(validTools.flatMap(t => t.rbac.modelRoles.required))
    ];

    // RULE 4: Union of model denied roles
    const modelDeniedRoles = [
      ...new Set(validTools.flatMap(t => t.rbac.modelRoles.denied))
    ];

    // RULE 5: Intersection of allowed tiers (most restrictive)
    const allowedTiers = this.intersectTiers(
      validTools.map(t => t.rbac.modelTiers.allowed)
    );

    // RULE 6: Union of denied tiers
    const deniedTiers = [
      ...new Set(validTools.flatMap(t => t.rbac.modelTiers.denied))
    ];

    // RULE 7: Highest trust threshold across all tools (most restrictive)
    const minTrustThresholds = this.mergeMinTrustThresholds(validTools);

    const inherited = {
      userRoles: {
        required: userRequiredRoles,
        denied: userDeniedRoles,
      },
      modelRoles: {
        required: modelRequiredRoles,
        denied: modelDeniedRoles,
      },
      modelTiers: {
        allowed: allowedTiers,
        denied: deniedTiers,
      },
      minTrustThresholds,
    };

    this.logger.info({
      toolCount: validTools.length,
      inherited,
    }, 'tool_registry.calculate_inherited_rbac_complete');

    return inherited;
  }

  /**
   * Calculate intersection of allowed model tiers
   *
   * Sprint 61: Composition RBAC + Validation (T3.2)
   *
   * Returns the most restrictive set of allowed tiers. If any tool allows all tiers
   * (empty array), it's filtered out. The result is the intersection of all non-empty lists.
   *
   * @param tierLists - Array of allowed tier lists from constituent tools
   * @returns Intersection of tier lists (most restrictive)
   *
   * @example
   * ```typescript
   * // tool1 allows [basic, premium], tool2 allows [premium, enterprise]
   * intersectTiers([['basic', 'premium'], ['premium', 'enterprise']])
   * // Returns: ['premium'] (intersection)
   *
   * // tool1 allows all (empty), tool2 allows [premium]
   * intersectTiers([[], ['premium']])
   * // Returns: ['premium'] (empty filtered out)
   *
   * // All tools allow all
   * intersectTiers([[], []])
   * // Returns: [] (allow all)
   * ```
   */
  private intersectTiers(tierLists: string[][]): string[] {
    // Filter out empty lists (tools that allow all tiers)
    const nonEmptyLists = tierLists.filter(list => list.length > 0);

    if (nonEmptyLists.length === 0) {
      // All tools allow all tiers → composition allows all tiers
      return [];
    }

    // Intersection: tier must be in ALL lists
    const firstList = nonEmptyLists[0];
    return firstList.filter(tier =>
      nonEmptyLists.every(list => list.includes(tier))
    );
  }

  /**
   * Merge trust thresholds, taking maximum (most restrictive)
   *
   * Sprint 61: Composition RBAC + Validation (T3.3)
   *
   * For each trust dimension (reliability, fidelity, integrity, calibration),
   * takes the MAXIMUM threshold across all tools. This ensures the composition
   * requires the highest trust level needed by any constituent tool.
   *
   * @param tools - Array of constituent tool documents
   * @returns Merged trust thresholds (undefined if no tools require trust)
   *
   * @example
   * ```typescript
   * // tool1: reliability=80, tool2: reliability=90
   * // Result: reliability=90 (max, most restrictive)
   * ```
   */
  private mergeMinTrustThresholds(
    tools: ToolRegistryDocument[]
  ): any | undefined {
    // Collect all trust thresholds from tools
    const allThresholds = tools
      .map(t => t.rbac.minTrustThresholds)
      .filter(th => th !== undefined);

    if (allThresholds.length === 0) {
      // No tools require trust thresholds → composition doesn't either
      return undefined;
    }

    // Group by scope (use first scope encountered, or 'tool-use' default)
    const scopes = allThresholds.map(th => th.scope || 'tool-use');
    const primaryScope = scopes[0] || 'tool-use';

    // For each dimension, take MAX threshold across all tools (most restrictive)
    const dimensions = ['reliability', 'fidelity', 'integrity', 'calibration'] as const;
    const merged: any = {
      scope: primaryScope,
    };

    for (const dim of dimensions) {
      const values = allThresholds
        .map(th => th[dim])
        .filter(v => v !== undefined) as number[];

      if (values.length > 0) {
        merged[dim] = Math.max(...values); // Highest threshold (most restrictive)
      }
    }

    this.logger.debug({
      toolCount: tools.length,
      thresholdsCount: allThresholds.length,
      merged,
    }, 'tool_registry.merge_min_trust_thresholds');

    return merged;
  }

  /**
   * Extract all tool IDs from composition steps, including nested compositions
   *
   * Sprint 61: Composition RBAC + Validation (T1.1)
   *
   * Recursively extracts all tool IDs from composition steps. For steps that reference
   * other compositions, this method recursively expands them to get the full set of
   * primitive tools required.
   *
   * Handles both CallStep (which invoke tools) and IfValueStep (which do not).
   *
   * @param steps - Array of composition steps to extract from
   * @returns Deduplicated array of all primitive tool IDs (compositions expanded)
   *
   * @example
   * ```typescript
   * const steps = [
   *   { id: 'step1', call: 'tool.get_user' },           // primitive tool
   *   { id: 'step2', call: 'composition.send_alert' },  // composition (will be expanded)
   *   { id: 'step3', if: { condition: {...}, then: 'A', else: 'B' } }  // no tool call
   * ];
   * const toolIds = await extractToolIds(steps);
   * // Returns: ['tool.get_user', 'tool.send_message', 'tool.log_event']
   * //          (composition.send_alert expanded to its constituent tools)
   * ```
   */
  private async extractToolIds(steps: Step[]): Promise<string[]> {
    const toolIds: Set<string> = new Set();

    for (const step of steps) {
      // Only CallStep contains tool invocations
      if (isCallStep(step)) {
        const callStep = step as CallStep;
        const toolId = callStep.call;

        // Check if this tool is itself a composition (nested composition)
        const referencedTool = await this.getTool(toolId);

        if (referencedTool && referencedTool.source === 'composition') {
          // Tool is a composition - recursively expand to get its constituent tools
          // Constituent tool IDs are stored in sourceMetadata.composition.toolIds
          const constituentToolIds = referencedTool.sourceMetadata?.composition?.toolIds;

          if (constituentToolIds && constituentToolIds.length > 0) {
            this.logger.debug({
              compositionId: toolId,
              constituentToolCount: constituentToolIds.length,
              constituentToolIds,
            }, 'tool_registry.extract_tool_ids_nested_composition');

            // Recursively expand each constituent tool (in case any are also compositions)
            for (const constituentToolId of constituentToolIds) {
              const constituentTool = await this.getTool(constituentToolId);
              if (constituentTool && constituentTool.source === 'composition') {
                // Nested composition within a composition - recurse further
                const nestedToolIds = constituentTool.sourceMetadata?.composition?.toolIds || [];
                nestedToolIds.forEach(id => toolIds.add(id));
              } else {
                // Primitive tool - add directly
                toolIds.add(constituentToolId);
              }
            }
          } else {
            // Composition has no constituent tools (malformed) - log warning but don't fail
            this.logger.warn({
              compositionId: toolId,
            }, 'tool_registry.extract_tool_ids_empty_composition');
          }
        } else {
          // Primitive tool - add directly
          toolIds.add(toolId);
        }
      }
      // IfValueStep does not invoke tools, so we skip it
    }

    this.logger.debug({
      stepCount: steps.length,
      uniqueToolCount: toolIds.size,
      toolIds: Array.from(toolIds),
    }, 'tool_registry.extract_tool_ids_result');

    return Array.from(toolIds);
  }

  /**
   * Apply RBAC filtering to tools (post-query)
   * This handles complex JSONB queries that aren't easily done in PostgreSQL
   */
  private applyRbacFilter(
    tools: ToolRegistryDocument[],
    rbacFilter: { userRoles?: string[]; modelId?: string }
  ): ToolRegistryDocument[] {
    return tools.filter((tool) => {
      // Filter by user roles
      if (rbacFilter.userRoles && rbacFilter.userRoles.length > 0) {
        const hasRequiredRoles =
          tool.rbac.userRoles.required.length === 0 ||
          tool.rbac.userRoles.required.some((role) =>
            rbacFilter.userRoles!.includes(role)
          );
        const hasDeniedRoles = tool.rbac.userRoles.denied.some((role) =>
          rbacFilter.userRoles!.includes(role)
        );

        if (!hasRequiredRoles || hasDeniedRoles) {
          return false;
        }
      }

      // Model-based filtering will be implemented in Sprint 58
      // For now, we only check if model roles are empty (Sprint 57)
      if (rbacFilter.modelId) {
        // Skip model RBAC filtering for now (Sprint 58)
        return true;
      }

      return true;
    });
  }

  /**
   * Validate namespace paths conform to naming rules
   * Sprint 67: Tool Namespacing Foundation
   *
   * Valid paths:
   * - Lowercase alphanumeric with hyphens and slashes
   * - No leading or trailing slashes
   * - No consecutive slashes
   *
   * @param namespaces - Array of namespace paths to validate
   * @throws Error if any namespace path is invalid
   */
  private validateNamespacePaths(namespaces: string[]): void {
    const validPathRegex = /^[a-z0-9\-\/]+$/;

    for (const ns of namespaces) {
      if (!validPathRegex.test(ns)) {
        throw new Error(
          `Invalid namespace path "${ns}": must contain only lowercase letters, numbers, hyphens, and slashes`
        );
      }

      if (ns.startsWith('/') || ns.endsWith('/')) {
        throw new Error(
          `Invalid namespace path "${ns}": cannot start or end with a slash`
        );
      }

      if (ns.includes('//')) {
        throw new Error(
          `Invalid namespace path "${ns}": cannot contain consecutive slashes`
        );
      }
    }
  }

  /**
   * Update namespace metadata with current tool count
   * Sprint 67: Tool Namespacing Foundation
   *
   * Creates or updates a document in platform_tool_namespaces collection with:
   * - path: The namespace path (e.g., 'platform/admin')
   * - displayName: Human-readable name (e.g., 'Platform Admin')
   * - parent: Parent namespace path (e.g., 'platform')
   * - toolCount: Number of tools in this namespace
   * - tags: Optional categorization tags
   *
   * @param namespacePath - Namespace path to update
   */
  private async updateNamespaceToolCount(namespacePath: string): Promise<void> {
    const NAMESPACE_COLLECTION = 'platform_tool_namespaces';

    try {
      // Determine parent namespace
      const parent = namespacePath.includes('/')
        ? namespacePath.substring(0, namespacePath.lastIndexOf('/'))
        : null;

      // Count tools in this namespace using array-overlap query
      const tools = await this.queryTools({
        namespaceFilter: [namespacePath],
      });

      const toolCount = tools.length;

      // Generate display name
      const displayName = this.generateDisplayName(namespacePath);

      // Upsert namespace metadata
      await this.store.set(NAMESPACE_COLLECTION, namespacePath, {
        path: namespacePath,
        displayName,
        parent,
        toolCount,
        tags: [],
        createdAt: new Date(),
        lastUpdatedAt: new Date(),
      });

      this.logger.debug({
        namespace: namespacePath,
        toolCount,
        parent,
      }, 'tool_registry.namespace_metadata_updated');
    } catch (err) {
      this.logger.error({
        namespace: namespacePath,
        error: err instanceof Error ? err.message : String(err),
      }, 'tool_registry.namespace_metadata_update_error');
      throw err;
    }
  }

  /**
   * Generate human-readable display name from namespace path
   * Sprint 67: Tool Namespacing Foundation
   *
   * Examples:
   * - 'platform/admin' → 'Platform Admin'
   * - 'domain/creative' → 'Domain Creative'
   * - 'ai/generation' → 'Ai Generation'
   *
   * @param path - Namespace path
   * @returns Display name
   */
  private generateDisplayName(path: string): string {
    return path
      .split('/')
      .map((segment) => {
        // Capitalize first letter of each segment
        return segment.charAt(0).toUpperCase() + segment.slice(1);
      })
      .join(' ');
  }

  /**
   * Auto-assign namespaces based on tool naming conventions and source metadata
   * Sprint 67: Tool Namespacing Foundation
   *
   * Returns hierarchical namespace paths for a tool based on:
   * - Tool name prefix (bit.*, tool.*, model.*, composition.*)
   * - Tool source (internal, mcp, composition)
   * - Semantic categorization (keywords in name/description)
   *
   * @param tool - Tool document to categorize
   * @returns Array of namespace paths (e.g., ['platform/admin', 'platform', 'admin'])
   */
  private assignNamespaces(tool: ToolRegistryDocument): string[] {
    const namespaces: string[] = [];
    const name = tool.canonicalName || '';
    const nameLower = name.toLowerCase();
    const description = tool.description?.toLowerCase() || '';

    // Defensive validation: Handle missing canonicalName
    if (!name || name.trim() === '') {
      this.logger.warn({
        toolId: tool.id,
        source: tool.source,
        fallback: 'uncategorized',
      }, 'tool_registry.namespace_assignment_invalid_name');
      return ['uncategorized'];
    }

    // ========================================
    // Rule 1: Platform tools (bit.* prefix)
    // ========================================
    if (name.startsWith('bit.')) {
      namespaces.push('platform/admin', 'platform', 'admin');

      // Specialized sub-namespaces based on function area
      if (name.startsWith('bit.config.')) {
        namespaces.push('platform/config', 'configuration');
      } else if (name.startsWith('bit.flags.')) {
        namespaces.push('platform/flags', 'feature-flags');
      } else if (name.startsWith('bit.log.')) {
        namespaces.push('platform/logging', 'logging');
      } else if (['bit.info', 'bit.health', 'bit.readiness'].includes(name)) {
        namespaces.push('platform/monitoring', 'monitoring');
      } else if (['bit.drain', 'bit.shutdown', 'bit.restart'].includes(name)) {
        namespaces.push('platform/lifecycle');
      }
    }

    // ========================================
    // Rule 2: Tool registry admin (tool.* prefix)
    // ========================================
    else if (name.startsWith('tool.')) {
      namespaces.push('platform/tools', 'platform/admin', 'admin', 'tooling');
    }

    // ========================================
    // Rule 3: Model registry admin (model.* prefix)
    // ========================================
    else if (name.startsWith('model.')) {
      namespaces.push('platform/models', 'platform/admin', 'admin', 'ai/models');
    }

    // ========================================
    // Rule 4: Composition admin (composition.* prefix)
    // ========================================
    else if (name.startsWith('composition.')) {
      namespaces.push('platform/compositions', 'platform/admin', 'admin', 'tooling');
    }

    // ========================================
    // Rule 5: Domain tools (MCP or composition source)
    // ========================================
    else if (tool.source === 'mcp' || tool.source === 'composition') {
      namespaces.push('domain');

      // Semantic categorization based on keywords

      // Creative tools: image generation, art, design
      const isCreativeImage =
        nameLower.includes('image') ||
        nameLower.includes('generate') ||
        nameLower.includes('create') ||
        description.includes('image') ||
        description.includes('generate');

      if (isCreativeImage) {
        namespaces.push('domain/creative', 'domain/image', 'creative/image', 'ai/generation');
      }

      // Streaming tools: OBS, scenes, video production
      const isStreaming =
        nameLower.includes('obs') ||
        nameLower.includes('scene') ||
        nameLower.includes('stream') ||
        description.includes('obs') ||
        description.includes('scene');

      if (isStreaming) {
        namespaces.push('domain/streaming', 'platforms/obs', 'video/production');
      }

      // Video tools: video processing, encoding
      const isVideo =
        nameLower.includes('video') ||
        description.includes('video');

      if (isVideo && !isStreaming) {
        // Don't duplicate if already categorized as streaming
        namespaces.push('domain/video', 'creative/video');
      }

      // Story/narrative tools: writing, storytelling, plot
      const isStory =
        nameLower.includes('story') ||
        nameLower.includes('narrative') ||
        nameLower.includes('plot') ||
        nameLower.includes('character') ||
        description.includes('story') ||
        description.includes('narrative');

      if (isStory) {
        namespaces.push('domain/creative', 'domain/storytelling', 'creative/writing');
      }

      // Data/analytics tools: queries, analytics, data processing
      const isData =
        nameLower.includes('data') ||
        nameLower.includes('analytics') ||
        nameLower.includes('query') ||
        nameLower.includes('analyze') ||
        description.includes('data') ||
        description.includes('analytics');

      if (isData) {
        namespaces.push('domain/data', 'domain/analytics');
      }

      // If no semantic match, keep just 'domain'
      // This is acceptable - not all domain tools need subcategories
    }

    // ========================================
    // Fallback: Uncategorized
    // ========================================
    if (namespaces.length === 0) {
      this.logger.warn({
        toolId: tool.id,
        canonicalName: name,
        source: tool.source,
        fallback: 'uncategorized',
      }, 'tool_registry.namespace_assignment_no_match');
      namespaces.push('uncategorized');
    }

    // Remove duplicates and return
    const uniqueNamespaces = Array.from(new Set(namespaces));

    this.logger.debug({
      toolId: tool.id,
      canonicalName: name,
      source: tool.source,
      namespaces: uniqueNamespaces,
    }, 'tool_registry.namespaces_assigned');

    return uniqueNamespaces;
  }
}
