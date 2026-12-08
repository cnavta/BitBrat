/**
 * Namespace Query Methods Unit Tests
 *
 * Tests for queryToolsByNamespaces() and queryToolsByNamespacePrefix() methods
 * Sprint 68: Dynamic MCP Endpoint Routing (Task 2.1.3)
 */

import { ToolRegistry } from '../tool-registry';
import { ToolRegistryDocument, ToolSource } from '../../types';
import { IDocumentStore } from '../../../../../common/persistence/interfaces';
import pino from 'pino';

// Mock DocumentStore for unit tests (no database required)
const mockStore: IDocumentStore = {
  get: jest.fn(),
  set: jest.fn(),
  delete: jest.fn(),
  query: jest.fn(),
  getAll: jest.fn(),
  watch: jest.fn(),
  batch: jest.fn(),
  health: jest.fn(),
};

const logger = pino({ level: 'silent' }); // Silent logger for tests

// Helper function to create minimal valid tool document for testing
function createTestTool(
  id: string,
  canonicalName: string,
  namespaces: string[],
  source: ToolSource = 'internal'
): ToolRegistryDocument {
  return {
    id,
    canonicalName,
    description: `Test tool: ${canonicalName}`,
    source,
    sourceMetadata: {},
    inputSchema: {},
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
    tags: [],
    namespaces, // Sprint 67+: All tools have namespaces
    relatedTools: [],
    importedAt: new Date(),
    lastUpdatedAt: new Date(),
  };
}

describe('ToolRegistry - Namespace Query Methods', () => {
  let registry: ToolRegistry;

  beforeEach(() => {
    registry = new ToolRegistry(mockStore, logger);
    jest.clearAllMocks();
  });

  describe('queryToolsByNamespaces (array-overlap, exact match)', () => {
    it('should query tools with array-overlap operator', async () => {
      const mockTools = [
        createTestTool('tool1', 'bit.config.get', ['platform/admin', 'platform/config']),
        createTestTool('tool2', 'image.generate', ['domain/creative']),
      ];

      (mockStore.query as jest.Mock).mockResolvedValue(mockTools);

      const result = await registry.queryToolsByNamespaces(['platform/admin', 'domain/creative']);

      // Verify DocumentStore.query called with correct parameters
      expect(mockStore.query).toHaveBeenCalledWith('platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-overlap',
          value: ['platform/admin', 'domain/creative']
        }]
      });

      expect(result).toHaveLength(2);
      expect(result).toEqual(mockTools);
    });

    it('should return all tools when namespaces array is empty', async () => {
      const mockTools = [
        createTestTool('tool1', 'bit.config.get', ['platform/admin']),
        createTestTool('tool2', 'image.generate', ['domain/creative']),
      ];

      // Mock queryTools() to return all tools
      jest.spyOn(registry, 'queryTools').mockResolvedValue(mockTools);

      const result = await registry.queryToolsByNamespaces([]);

      // Should call queryTools({}) for empty array
      expect(registry.queryTools).toHaveBeenCalledWith({});
      expect(result).toHaveLength(2);
      expect(result).toEqual(mockTools);
    });

    it('should return tools matching ANY of the specified namespaces', async () => {
      const platformTool = createTestTool('tool1', 'bit.info', ['platform', 'platform/admin']);
      const creativeTool = createTestTool('tool2', 'image.create', ['domain/creative']);
      const dataTool = createTestTool('tool3', 'query.analyze', ['domain/data']);

      (mockStore.query as jest.Mock).mockResolvedValue([platformTool, creativeTool]);

      const result = await registry.queryToolsByNamespaces(['platform/admin', 'domain/creative']);

      // Should return tools with platform/admin OR domain/creative (not data tool)
      expect(result).toHaveLength(2);
      expect(result).toContain(platformTool);
      expect(result).toContain(creativeTool);
    });

    it('should log namespace paths and tool count', async () => {
      const loggerSpy = jest.spyOn(logger, 'debug');
      (mockStore.query as jest.Mock).mockResolvedValue([
        createTestTool('tool1', 'bit.info', ['platform']),
      ]);

      await registry.queryToolsByNamespaces(['platform', 'domain']);

      // Verify logging includes namespaces and toolCount
      expect(loggerSpy).toHaveBeenCalledWith(
        'tool_registry.query_by_namespaces',
        expect.objectContaining({
          namespaces: ['platform', 'domain'],
          toolCount: 1,
        })
      );
    });

    it('should handle undefined namespaces parameter', async () => {
      jest.spyOn(registry, 'queryTools').mockResolvedValue([]);

      await registry.queryToolsByNamespaces(undefined as any);

      expect(registry.queryTools).toHaveBeenCalledWith({});
    });

    it('should return exact namespace matches only (no prefix matching)', async () => {
      const tools = [
        createTestTool('tool1', 'bit.info', ['platform']), // exact match
      ];

      (mockStore.query as jest.Mock).mockResolvedValue(tools);

      const result = await registry.queryToolsByNamespaces(['platform']);

      // array-overlap uses exact match, so 'platform/admin' should NOT match 'platform'
      expect(mockStore.query).toHaveBeenCalledWith('platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-overlap', // exact match, not prefix
          value: ['platform']
        }]
      });

      expect(result).toEqual(tools);
    });
  });

  describe('queryToolsByNamespacePrefix (array-prefix-match, hierarchical)', () => {
    it('should query tools with array-prefix-match operator', async () => {
      const mockTools = [
        createTestTool('tool1', 'bit.info', ['platform']),
        createTestTool('tool2', 'bit.config.get', ['platform/admin']),
      ];

      (mockStore.query as jest.Mock)
        .mockResolvedValueOnce([mockTools[0], mockTools[1]]) // 'platform' prefix
        .mockResolvedValueOnce([]); // 'domain' prefix (empty)

      const result = await registry.queryToolsByNamespacePrefix(['platform', 'domain']);

      // Should make 2 separate queries (one per prefix)
      expect(mockStore.query).toHaveBeenCalledTimes(2);

      expect(mockStore.query).toHaveBeenNthCalledWith(1, 'platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-prefix-match',
          value: 'platform'
        }]
      });

      expect(mockStore.query).toHaveBeenNthCalledWith(2, 'platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-prefix-match',
          value: 'domain'
        }]
      });

      expect(result).toHaveLength(2);
    });

    it('should return all tools when prefixes array is empty', async () => {
      const mockTools = [
        createTestTool('tool1', 'bit.info', ['platform']),
      ];

      jest.spyOn(registry, 'queryTools').mockResolvedValue(mockTools);

      const result = await registry.queryToolsByNamespacePrefix([]);

      expect(registry.queryTools).toHaveBeenCalledWith({});
      expect(result).toEqual(mockTools);
    });

    it('should merge results from multiple prefix queries', async () => {
      const platformTools = [
        createTestTool('tool1', 'bit.info', ['platform']),
        createTestTool('tool2', 'bit.config.get', ['platform/admin']),
      ];

      const domainTools = [
        createTestTool('tool3', 'image.create', ['domain/creative']),
      ];

      (mockStore.query as jest.Mock)
        .mockResolvedValueOnce(platformTools)  // 'platform' prefix
        .mockResolvedValueOnce(domainTools);    // 'domain' prefix

      const result = await registry.queryToolsByNamespacePrefix(['platform', 'domain']);

      // Should merge results from both queries
      expect(result).toHaveLength(3);
      expect(result).toContainEqual(platformTools[0]);
      expect(result).toContainEqual(platformTools[1]);
      expect(result).toContainEqual(domainTools[0]);
    });

    it('should deduplicate tools when multiple prefixes match same tool', async () => {
      const sharedTool = createTestTool('tool1', 'bit.info', ['platform', 'admin']);

      // Both queries return the same tool
      (mockStore.query as jest.Mock)
        .mockResolvedValueOnce([sharedTool])  // 'platform' prefix
        .mockResolvedValueOnce([sharedTool]); // 'admin' prefix

      const result = await registry.queryToolsByNamespacePrefix(['platform', 'admin']);

      // Should deduplicate by tool ID
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('tool1');
    });

    it('should include sub-namespaces (hierarchical matching)', async () => {
      const tools = [
        createTestTool('tool1', 'bit.info', ['platform']),
        createTestTool('tool2', 'bit.config.get', ['platform/admin']),
        createTestTool('tool3', 'bit.config.set', ['platform/admin/config']),
      ];

      (mockStore.query as jest.Mock).mockResolvedValue(tools);

      const result = await registry.queryToolsByNamespacePrefix(['platform']);

      // array-prefix-match should include ALL sub-namespaces
      // 'platform' matches: 'platform', 'platform/admin', 'platform/admin/config'
      expect(mockStore.query).toHaveBeenCalledWith('platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-prefix-match',
          value: 'platform'
        }]
      });

      expect(result).toHaveLength(3);
    });

    it('should log prefixes and tool count', async () => {
      const loggerSpy = jest.spyOn(logger, 'debug');
      (mockStore.query as jest.Mock).mockResolvedValue([
        createTestTool('tool1', 'bit.info', ['platform']),
      ]);

      await registry.queryToolsByNamespacePrefix(['platform']);

      expect(loggerSpy).toHaveBeenCalledWith(
        'tool_registry.query_by_namespace_prefix',
        expect.objectContaining({
          prefixes: ['platform'],
          toolCount: 1,
        })
      );
    });

    it('should handle undefined prefixes parameter', async () => {
      jest.spyOn(registry, 'queryTools').mockResolvedValue([]);

      await registry.queryToolsByNamespacePrefix(undefined as any);

      expect(registry.queryTools).toHaveBeenCalledWith({});
    });

    it('should handle single prefix without array wrapper', async () => {
      const tools = [
        createTestTool('tool1', 'image.create', ['domain/creative']),
      ];

      (mockStore.query as jest.Mock).mockResolvedValue(tools);

      const result = await registry.queryToolsByNamespacePrefix(['domain/creative']);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('tool1');
    });

    it('should preserve tool order from query results', async () => {
      const tool1 = createTestTool('tool1', 'bit.info', ['platform']);
      const tool2 = createTestTool('tool2', 'bit.config.get', ['platform/admin']);
      const tool3 = createTestTool('tool3', 'image.create', ['domain/creative']);

      (mockStore.query as jest.Mock)
        .mockResolvedValueOnce([tool1, tool2])  // 'platform' prefix
        .mockResolvedValueOnce([tool3]);         // 'domain' prefix

      const result = await registry.queryToolsByNamespacePrefix(['platform', 'domain']);

      // Order should be preserved from merged results
      expect(result).toHaveLength(3);
      expect(result.map(t => t.id)).toEqual(['tool1', 'tool2', 'tool3']);
    });

    it('should handle deeply nested namespace prefixes', async () => {
      const deepTool = createTestTool('tool1', 'bit.config.advanced.set', [
        'platform/admin/config/advanced'
      ]);

      (mockStore.query as jest.Mock).mockResolvedValue([deepTool]);

      const result = await registry.queryToolsByNamespacePrefix(['platform/admin/config']);

      // Should match deep namespace starting with 'platform/admin/config'
      expect(mockStore.query).toHaveBeenCalledWith('platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-prefix-match',
          value: 'platform/admin/config'
        }]
      });

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(deepTool);
    });
  });

  describe('Edge cases and error handling', () => {
    it('should handle empty query results gracefully', async () => {
      (mockStore.query as jest.Mock).mockResolvedValue([]);

      const result1 = await registry.queryToolsByNamespaces(['nonexistent']);
      const result2 = await registry.queryToolsByNamespacePrefix(['nonexistent']);

      expect(result1).toEqual([]);
      expect(result2).toEqual([]);
    });

    it('should handle DocumentStore query errors', async () => {
      const error = new Error('Database connection failed');
      (mockStore.query as jest.Mock).mockRejectedValue(error);

      await expect(registry.queryToolsByNamespaces(['platform'])).rejects.toThrow(error);
      await expect(registry.queryToolsByNamespacePrefix(['platform'])).rejects.toThrow(error);
    });

    it('should handle tools with empty namespaces array', async () => {
      const toolWithoutNamespaces = createTestTool('tool1', 'legacy.tool', []);

      (mockStore.query as jest.Mock).mockResolvedValue([toolWithoutNamespaces]);

      const result = await registry.queryToolsByNamespaces(['platform']);

      // Tool with empty namespaces should not match any query
      // (This depends on DocumentStore implementation, test verifies behavior)
      expect(mockStore.query).toHaveBeenCalled();
    });

    it('should handle special characters in namespace paths', async () => {
      // Valid: hyphens and slashes
      const validTool = createTestTool('tool1', 'test-tool', ['platform/admin-tools']);

      (mockStore.query as jest.Mock).mockResolvedValue([validTool]);

      const result = await registry.queryToolsByNamespaces(['platform/admin-tools']);

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(validTool);
    });

    it('should handle large result sets without memory issues', async () => {
      // Create 1000 tools
      const manyTools = Array.from({ length: 1000 }, (_, i) =>
        createTestTool(`tool${i}`, `tool.${i}`, ['platform'])
      );

      (mockStore.query as jest.Mock).mockResolvedValue(manyTools);

      const result = await registry.queryToolsByNamespaces(['platform']);

      expect(result).toHaveLength(1000);
    });

    it('should handle concurrent queries correctly', async () => {
      const platformTools = [createTestTool('tool1', 'bit.info', ['platform'])];
      const domainTools = [createTestTool('tool2', 'image.create', ['domain'])];

      (mockStore.query as jest.Mock)
        .mockResolvedValueOnce(platformTools)
        .mockResolvedValueOnce(domainTools);

      // Execute queries concurrently
      const [result1, result2] = await Promise.all([
        registry.queryToolsByNamespaces(['platform']),
        registry.queryToolsByNamespaces(['domain'])
      ]);

      expect(result1).toEqual(platformTools);
      expect(result2).toEqual(domainTools);
    });
  });

  describe('Integration with existing queryTools() method', () => {
    it('should use same DocumentStore instance', async () => {
      (mockStore.query as jest.Mock).mockResolvedValue([]);

      await registry.queryToolsByNamespaces(['platform']);

      // Verify mockStore.query was called (confirms same instance)
      expect(mockStore.query).toHaveBeenCalled();
    });

    it('should not interfere with existing namespaceFilter in queryTools()', async () => {
      const tools = [createTestTool('tool1', 'bit.info', ['platform'])];

      (mockStore.query as jest.Mock).mockResolvedValue(tools);

      // Call new method
      await registry.queryToolsByNamespaces(['platform']);

      // Then call existing method with namespaceFilter
      await registry.queryTools({ namespaceFilter: ['domain'] });

      // Both should work independently
      expect(mockStore.query).toHaveBeenCalledTimes(2);
    });
  });
});
