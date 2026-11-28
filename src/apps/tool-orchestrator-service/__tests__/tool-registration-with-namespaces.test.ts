/**
 * Tool Registration with Namespaces - Integration Tests
 *
 * Tests for automatic namespace assignment during tool registration
 * Sprint 67: Tool Namespacing Foundation
 *
 * NOTE: These are integration tests requiring a PostgreSQL database.
 * Tests will be skipped if DATABASE_URL environment variable is not set.
 */

import { createDocumentStore } from '../../../common/persistence/factory';
import { IDocumentStore } from '../../../common/persistence/interfaces';
import { ToolRegistry } from '../modules/registry/tool-registry';
import { ToolRegistryDocument } from '../modules/types';
import pino from 'pino';

const describeIf = (condition: boolean) => (condition ? describe : describe.skip);
const hasDatabase = !!process.env.DATABASE_URL;

const logger = pino({ level: 'silent' });

describeIf(hasDatabase)('Tool Registration with Namespaces (Integration)', () => {
  let store: IDocumentStore;
  let registry: ToolRegistry;

  beforeAll(async () => {
    store = await createDocumentStore();
    registry = new ToolRegistry(store, logger);
  });

  afterEach(async () => {
    // Clean up test tools after each test
    try {
      await store.delete('platform_tool_registry', 'test-tool-1');
      await store.delete('platform_tool_registry', 'test-tool-2');
      await store.delete('platform_tool_registry', 'test-tool-3');
      await store.delete('platform_tool_registry', 'test-invalid-namespace');
      await store.delete('platform_tool_namespaces', 'platform/admin');
      await store.delete('platform_tool_namespaces', 'domain');
    } catch (err) {
      // Ignore cleanup errors
    }
  });

  describe('Automatic namespace assignment', () => {
    it('should auto-assign namespaces when not provided', async () => {
      const tool: ToolRegistryDocument = {
        id: 'test-tool-1',
        canonicalName: 'bit.config.get',
        description: 'Test config tool',
        source: 'internal',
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
        relatedTools: [],
        // namespaces intentionally omitted
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await registry.registerTool(tool);

      // Retrieve tool and verify namespaces were assigned
      const retrieved = await store.get<ToolRegistryDocument>('platform_tool_registry', 'test-tool-1');

      expect(retrieved).not.toBeNull();
      expect(retrieved!.namespaces).toBeDefined();
      expect(retrieved!.namespaces!.length).toBeGreaterThan(0);
      expect(retrieved!.namespaces).toContain('platform/admin');
      expect(retrieved!.namespaces).toContain('platform/config');
    });

    it('should not override existing namespaces', async () => {
      const tool: ToolRegistryDocument = {
        id: 'test-tool-2',
        canonicalName: 'custom.tool',
        description: 'Tool with predefined namespaces',
        source: 'internal',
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
        relatedTools: [],
        namespaces: ['custom/namespace'],
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await registry.registerTool(tool);

      const retrieved = await store.get<ToolRegistryDocument>('platform_tool_registry', 'test-tool-2');

      expect(retrieved!.namespaces).toEqual(['custom/namespace']);
    });
  });

  describe('Namespace validation', () => {
    it('should reject uppercase letters in namespace paths', async () => {
      const tool: ToolRegistryDocument = {
        id: 'test-invalid-namespace',
        canonicalName: 'test.tool',
        description: 'Test',
        source: 'internal',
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
        relatedTools: [],
        namespaces: ['Platform/Admin'], // Invalid: uppercase
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await expect(registry.registerTool(tool)).rejects.toThrow(
        'must contain only lowercase letters'
      );
    });

    it('should reject leading slashes in namespace paths', async () => {
      const tool: ToolRegistryDocument = {
        id: 'test-invalid-namespace',
        canonicalName: 'test.tool',
        description: 'Test',
        source: 'internal',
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
        relatedTools: [],
        namespaces: ['/platform/admin'], // Invalid: leading slash
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await expect(registry.registerTool(tool)).rejects.toThrow(
        'cannot start or end with a slash'
      );
    });

    it('should reject trailing slashes in namespace paths', async () => {
      const tool: ToolRegistryDocument = {
        id: 'test-invalid-namespace',
        canonicalName: 'test.tool',
        description: 'Test',
        source: 'internal',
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
        relatedTools: [],
        namespaces: ['platform/admin/'], // Invalid: trailing slash
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await expect(registry.registerTool(tool)).rejects.toThrow(
        'cannot start or end with a slash'
      );
    });

    it('should reject consecutive slashes in namespace paths', async () => {
      const tool: ToolRegistryDocument = {
        id: 'test-invalid-namespace',
        canonicalName: 'test.tool',
        description: 'Test',
        source: 'internal',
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
        relatedTools: [],
        namespaces: ['platform//admin'], // Invalid: consecutive slashes
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await expect(registry.registerTool(tool)).rejects.toThrow(
        'cannot contain consecutive slashes'
      );
    });
  });

  describe('Namespace metadata updates', () => {
    it('should create namespace metadata after registration', async () => {
      const tool: ToolRegistryDocument = {
        id: 'test-tool-3',
        canonicalName: 'test.mcp.tool',
        description: 'Test MCP tool',
        source: 'mcp',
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
        relatedTools: [],
        // Will be auto-assigned as 'domain'
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await registry.registerTool(tool);

      // Wait a bit for async metadata update
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Verify namespace metadata was created
      const metadata = await store.get('platform_tool_namespaces', 'domain');

      expect(metadata).toBeDefined();
      if (metadata) {
        expect(metadata.path).toBe('domain');
        expect(metadata.displayName).toBe('Domain');
        expect(metadata.toolCount).toBeGreaterThanOrEqual(1);
      }
    });
  });

  describe('Namespace queries', () => {
    it('should query tools by namespace filter', async () => {
      // Register tool with known namespace
      const tool: ToolRegistryDocument = {
        id: 'test-tool-1',
        canonicalName: 'bit.flags.get',
        description: 'Test flag tool',
        source: 'internal',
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
        relatedTools: [],
        importedAt: new Date(),
        lastUpdatedAt: new Date(),
      };

      await registry.registerTool(tool);

      // Query by namespace
      const results = await registry.queryTools({
        namespaceFilter: ['platform/flags'],
      });

      expect(results.length).toBeGreaterThanOrEqual(1);
      const foundTool = results.find((t) => t.id === 'test-tool-1');
      expect(foundTool).toBeDefined();
      expect(foundTool!.namespaces).toContain('platform/flags');
    });
  });
});
