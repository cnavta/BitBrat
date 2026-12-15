/**
 * Data Migration Script: Clean Corrupted Tool Canonical Names
 *
 * Sprint 68: Tool Namespacing Sprint 2
 *
 * Problem: 794 out of 959 tools have corrupted canonical names with namespace
 * prefixes embedded (e.g., "domain.domain/creative.domain/storytelling.start_story"
 * instead of just "start_story").
 *
 * This script:
 * 1. Queries all tools from platform_tool_registry
 * 2. Extracts clean canonical names using the same logic as tool-registry.ts
 * 3. Cleans namespace arrays (removes slashes, deduplicates)
 * 4. Updates tool records in-place
 *
 * Usage:
 *   npx ts-node scripts/migrate-tool-canonical-names.ts [context]
 *
 * Example:
 *   npx ts-node scripts/migrate-tool-canonical-names.ts staging
 *   npx ts-node scripts/migrate-tool-canonical-names.ts local
 */

import { Pool } from 'pg';
import * as path from 'path';
import * as fs from 'fs';
import { normalizeNamespacePath } from '../src/common/mcp/namespace-endpoints';

interface ToolRecord {
  id: string;
  data: {
    id: string;
    canonicalName: string;
    source: 'internal' | 'mcp' | 'composition';
    namespaces?: string[];
    sourceMetadata?: {
      mcpServer?: { name: string };
      bit?: { name: string };
    };
  };
}

/**
 * Extract clean canonical name from tool ID
 * Same logic as tool-registry.ts lines 500-531
 */
function extractCanonicalName(toolId: string, source: string): string {
  // Sanitize ID (replace : and / with .)
  const sanitizedId = toolId.replace(/[:\/]/g, '.');

  if (source === 'mcp') {
    // For MCP tools, extract last component after removing mcp: prefix
    const withoutMcpPrefix = sanitizedId.replace(/^mcp[.:]/, '');
    const parts = withoutMcpPrefix.split('.');

    // Look for a component that looks like a tool name
    const toolNameIndex = parts.findIndex(p =>
      p.includes('_') || p.startsWith('bit.') || p === 'get' || p === 'list' || p === 'create'
    );

    if (toolNameIndex >= 0) {
      return parts.slice(toolNameIndex).join('.');
    } else {
      // Fallback: take last component
      return parts[parts.length - 1];
    }
  } else if (source === 'composition') {
    // For compositions, remove composition prefix
    return sanitizedId.replace(/^composition\./, '');
  } else {
    // For internal tools, use as-is
    return sanitizedId;
  }
}

/**
 * Extract clean namespace array from tool metadata
 * Same logic as tool-registry.ts importFromBit (origin server as the namespace).
 * Sprint 75 (BL-028): the server name is made a valid namespace ("Tavily Web Search" gives "tavily-web-search").
 * This script used to write the name as it was, which is how such rows reached the registry.
 */
function extractNamespaces(tool: ToolRecord['data']): string[] {
  const namespaces: string[] = [];

  if (tool.source === 'mcp' && tool.sourceMetadata?.mcpServer?.name) {
    const namespace = normalizeNamespacePath(tool.sourceMetadata.mcpServer.name);
    if (namespace !== null) namespaces.push(namespace);
  }

  return namespaces;
}

async function main() {
  const context = process.argv[2] || 'local';
  console.log(`Migrating tool canonical names for context: ${context}`);

  // Load DATABASE_URL from .env file
  const repoRoot = path.resolve(__dirname, '..');
  const secureEnvPath = path.join(repoRoot, `.secure.${context}`, '.env');

  if (!fs.existsSync(secureEnvPath)) {
    console.error(`Error: .secure.${context}/.env not found`);
    console.error(`Expected path: ${secureEnvPath}`);
    process.exit(1);
  }

  const envContent = fs.readFileSync(secureEnvPath, 'utf-8');
  const dbUrlMatch = envContent.match(/^DATABASE_URL=(.+)$/m);

  if (!dbUrlMatch) {
    console.error(`Error: DATABASE_URL not found in ${secureEnvPath}`);
    process.exit(1);
  }

  const databaseUrl = dbUrlMatch[1].trim();
  console.log(`Connecting to PostgreSQL...`);

  const pool = new Pool({ connectionString: databaseUrl });

  try {
    // Query all tools
    const result = await pool.query<ToolRecord>(
      'SELECT id, data FROM platform_tool_registry'
    );

    console.log(`Found ${result.rows.length} tools in registry`);

    let migratedCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    for (const row of result.rows) {
      const tool = row.data;
      const originalCanonical = tool.canonicalName;
      const originalNamespaces = tool.namespaces || [];

      // Extract clean canonical name
      const cleanCanonical = extractCanonicalName(tool.id, tool.source);

      // Extract clean namespaces
      const cleanNamespaces = extractNamespaces(tool);

      // Check if migration needed
      const needsMigration =
        originalCanonical !== cleanCanonical ||
        JSON.stringify(originalNamespaces) !== JSON.stringify(cleanNamespaces);

      if (!needsMigration) {
        skippedCount++;
        continue;
      }

      try {
        // Update tool record
        await pool.query(
          `UPDATE platform_tool_registry
           SET data = jsonb_set(
             jsonb_set(data, '{canonicalName}', $1),
             '{namespaces}', $2
           ),
           updated_at = NOW()
           WHERE id = $3`,
          [
            JSON.stringify(cleanCanonical),
            JSON.stringify(cleanNamespaces),
            row.id
          ]
        );

        migratedCount++;

        if (migratedCount % 100 === 0) {
          console.log(`Migrated ${migratedCount} tools...`);
        }

        // Log significant changes
        if (originalCanonical.length > 50) {
          console.log(`  Fixed: "${originalCanonical}" → "${cleanCanonical}"`);
        }
      } catch (err) {
        console.error(`Error migrating tool ${row.id}:`, err);
        errorCount++;
      }
    }

    console.log('\n=== Migration Summary ===');
    console.log(`Total tools: ${result.rows.length}`);
    console.log(`Migrated: ${migratedCount}`);
    console.log(`Skipped (already clean): ${skippedCount}`);
    console.log(`Errors: ${errorCount}`);

  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error('Unhandled error:', err);
  process.exit(1);
});
