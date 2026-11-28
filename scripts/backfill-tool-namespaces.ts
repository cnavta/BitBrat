/**
 * Backfill Tool Namespaces
 * Sprint 67: Tool Namespacing Foundation
 *
 * This script populates the namespaces field for all existing tools in the
 * platform_tool_registry collection using the auto-assignment logic from ToolRegistry.
 *
 * Usage:
 *   npm run backfill-namespaces           # Execute backfill
 *   npm run backfill-namespaces -- --dry-run  # Preview without changes
 *
 * Environment Variables:
 *   DATABASE_URL - PostgreSQL connection string (required)
 *   DRY_RUN - Set to 'true' to preview changes without applying them
 */

import { createDocumentStore } from '../src/common/persistence/factory';
import { IDocumentStore } from '../src/common/persistence/interfaces';
import { Logger } from '../src/common/logging';
import type { ToolRegistryDocument, ToolSource } from '../src/apps/tool-orchestrator-service/modules/types';

const COLLECTION_NAME = 'platform_tool_registry';
const NAMESPACE_COLLECTION = 'platform_tool_namespaces';

/**
 * Auto-assign namespaces based on tool naming conventions and source metadata
 * Sprint 67: Tool Namespacing Foundation
 *
 * This is a copy of ToolRegistry.assignNamespaces() to avoid circular dependencies.
 * Keep this logic in sync with src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts
 *
 * @param tool - Tool document to categorize
 * @param logger - Logger instance
 * @returns Array of namespace paths (e.g., ['platform/admin', 'platform', 'admin'])
 */
function assignNamespaces(tool: ToolRegistryDocument, logger: any): string[] {
  const namespaces: string[] = [];
  const name = tool.canonicalName || '';
  const nameLower = name.toLowerCase();
  const description = tool.description?.toLowerCase() || '';

  // Defensive validation: Handle missing canonicalName
  if (!name || name.trim() === '') {
    logger.warn({
      toolId: tool.id,
      source: tool.source,
      fallback: 'uncategorized',
    }, 'namespace_assignment_invalid_name');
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
    logger.warn({
      toolId: tool.id,
      canonicalName: name,
      source: tool.source,
      fallback: 'uncategorized',
    }, 'namespace_assignment_no_match');
    namespaces.push('uncategorized');
  }

  // Remove duplicates and return
  const uniqueNamespaces = Array.from(new Set(namespaces));

  logger.debug({
    toolId: tool.id,
    canonicalName: name,
    source: tool.source,
    namespaces: uniqueNamespaces,
  }, 'namespaces_assigned');

  return uniqueNamespaces;
}

/**
 * Generate human-readable display name from namespace path
 *
 * Examples:
 * - 'platform/admin' → 'Platform Admin'
 * - 'domain/creative' → 'Domain Creative'
 * - 'ai/generation' → 'Ai Generation'
 *
 * @param path - Namespace path
 * @returns Display name
 */
function generateDisplayName(path: string): string {
  return path
    .split('/')
    .map((segment) => {
      // Capitalize first letter of each segment
      return segment.charAt(0).toUpperCase() + segment.slice(1);
    })
    .join(' ');
}

/**
 * Rebuild namespace metadata for all unique namespace paths
 */
async function rebuildNamespaceMetadata(
  store: IDocumentStore,
  allTools: ToolRegistryDocument[],
  logger: any
): Promise<void> {
  logger.info('Rebuilding namespace metadata...');

  // Collect all unique namespace paths
  const allNamespaces = new Set<string>();
  for (const tool of allTools) {
    if (tool.namespaces) {
      for (const ns of tool.namespaces) {
        allNamespaces.add(ns);
      }
    }
  }

  logger.info(`Found ${allNamespaces.size} unique namespaces`);

  // Build metadata for each namespace
  for (const namespacePath of allNamespaces) {
    const parent = namespacePath.includes('/')
      ? namespacePath.substring(0, namespacePath.lastIndexOf('/'))
      : null;

    // Count tools in this namespace
    const toolsInNamespace = allTools.filter((tool) =>
      tool.namespaces?.includes(namespacePath)
    );

    const displayName = generateDisplayName(namespacePath);

    await store.set(NAMESPACE_COLLECTION, namespacePath, {
      path: namespacePath,
      displayName,
      parent,
      toolCount: toolsInNamespace.length,
      tags: [],
      createdAt: new Date(),
      lastUpdatedAt: new Date(),
    });

    logger.debug({
      namespace: namespacePath,
      toolCount: toolsInNamespace.length,
    }, 'namespace_metadata_updated');
  }

  logger.info('✓ Namespace metadata rebuild complete');
}

/**
 * Main backfill function
 */
async function backfillNamespaces() {
  console.log('=== Tool Namespaces Backfill ===\n');

  // Configuration
  const DRY_RUN = process.argv.includes('--dry-run') || process.env.DRY_RUN === 'true';

  console.log(`Configuration:`);
  console.log(`  Dry Run: ${DRY_RUN ? 'YES (no database changes)' : 'NO'}`);
  console.log('');

  try {
    // Step 1: Initialize DocumentStore
    console.log('Step 1: Initializing DocumentStore...');
    const logger = new Logger('info');
    const store = await createDocumentStore();
    console.log('✓ DocumentStore initialized\n');

    // Step 2: Fetch all tools from registry
    console.log('Step 2: Fetching all tools from registry...');
    const allTools = await store.getAll<ToolRegistryDocument>(COLLECTION_NAME);
    console.log(`✓ Found ${allTools.length} tools\n`);

    // Step 3: Filter tools without namespaces
    console.log('Step 3: Identifying tools needing namespace assignment...');
    const toolsNeedingNamespaces = allTools.filter(
      (tool) => !tool.namespaces || tool.namespaces.length === 0
    );
    console.log(`✓ ${toolsNeedingNamespaces.length} tools need namespace assignment\n`);

    if (toolsNeedingNamespaces.length === 0) {
      console.log('✅ All tools already have namespaces assigned!');
      console.log('\nRunning metadata rebuild to ensure consistency...\n');

      if (!DRY_RUN) {
        await rebuildNamespaceMetadata(store, allTools, logger);
      }

      return;
    }

    // Step 4: Assign namespaces
    console.log('Step 4: Assigning namespaces...');

    const namespaceStats: Record<string, number> = {};
    const updatedTools: ToolRegistryDocument[] = [];

    for (const tool of toolsNeedingNamespaces) {
      const namespaces = assignNamespaces(tool, logger);

      // Track statistics
      for (const ns of namespaces) {
        namespaceStats[ns] = (namespaceStats[ns] || 0) + 1;
      }

      // Update tool object
      tool.namespaces = namespaces;
      tool.lastUpdatedAt = new Date();
      updatedTools.push(tool);
    }

    console.log(`✓ Namespace assignment complete\n`);

    // Step 5: Preview or apply changes
    if (DRY_RUN) {
      console.log('=== DRY RUN - Preview of Changes ===\n');

      console.log('Namespace distribution:');
      const sortedNamespaces = Object.entries(namespaceStats).sort(([, a], [, b]) => b - a);
      for (const [namespace, count] of sortedNamespaces) {
        console.log(`  ${namespace}: ${count} tools`);
      }
      console.log('');

      console.log('Sample tools (first 10):');
      for (const tool of updatedTools.slice(0, 10)) {
        console.log(`  - ${tool.canonicalName || tool.id}`);
        console.log(`    Namespaces: ${tool.namespaces?.join(', ')}`);
      }

      if (updatedTools.length > 10) {
        console.log(`  ... and ${updatedTools.length - 10} more\n`);
      }

      console.log(`\nTotal tools to update: ${updatedTools.length}`);
      console.log('Total unique namespaces: ' + Object.keys(namespaceStats).length);
      console.log('\nRun without --dry-run to apply changes.');

    } else {
      console.log('Step 5: Updating tools in database...');

      let updateCount = 0;
      for (const tool of updatedTools) {
        await store.set(COLLECTION_NAME, tool.id, tool);
        updateCount++;

        if (updateCount % 50 === 0) {
          console.log(`  Progress: ${updateCount}/${updatedTools.length} tools updated`);
        }
      }

      console.log(`✓ Updated ${updateCount} tools\n`);

      // Step 6: Rebuild namespace metadata
      console.log('Step 6: Rebuilding namespace metadata...');
      await rebuildNamespaceMetadata(store, allTools, logger);
      console.log('');

      // Step 7: Summary
      console.log('=== Backfill Summary ===');
      console.log(`Total tools in registry: ${allTools.length}`);
      console.log(`Tools updated: ${updatedTools.length}`);
      console.log(`Unique namespaces created: ${Object.keys(namespaceStats).length}`);
      console.log('');

      console.log('Top 10 namespaces by tool count:');
      const sortedNamespaces = Object.entries(namespaceStats).sort(([, a], [, b]) => b - a);
      for (const [namespace, count] of sortedNamespaces.slice(0, 10)) {
        console.log(`  ${namespace}: ${count} tools`);
      }
      console.log('');

      // Check for uncategorized tools
      const uncategorizedCount = namespaceStats['uncategorized'] || 0;
      if (uncategorizedCount > 0) {
        console.log(`⚠️  Warning: ${uncategorizedCount} tools assigned to 'uncategorized'`);
        console.log('   These tools may need manual review.\n');
      }

      console.log('✅ Backfill completed successfully!');
    }

  } catch (error) {
    console.error('\n❌ Backfill failed:', error);
    if (error instanceof Error) {
      console.error('Error:', error.message);
      console.error('Stack:', error.stack);
    }
    process.exit(1);
  }
}

// Execute if run directly
if (require.main === module) {
  backfillNamespaces().catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
