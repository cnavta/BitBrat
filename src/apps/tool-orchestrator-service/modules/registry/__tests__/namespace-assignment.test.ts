/**
 * Namespace Assignment Unit Tests
 *
 * Tests for assignNamespaces() method in ToolRegistry
 * Sprint 67: Tool Namespacing Foundation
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
function createTestTool(canonicalName: string, source: ToolSource = 'internal', description = ''): ToolRegistryDocument {
  return {
    id: `test-${canonicalName}`,
    canonicalName,
    description,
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
    relatedTools: [],
    importedAt: new Date(),
    lastUpdatedAt: new Date(),
  };
}

describe('ToolRegistry - Namespace Assignment', () => {
  let registry: ToolRegistry;

  beforeEach(() => {
    registry = new ToolRegistry(mockStore, logger);
    jest.clearAllMocks();
  });

  describe('Platform tools (bit.* prefix)', () => {
    it('should assign platform namespaces to bit.* tools', () => {
      const tool = createTestTool('bit.test');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('platform/admin');
      expect(namespaces).toContain('platform');
      expect(namespaces).toContain('admin');
    });

    it('should assign platform/config namespaces to bit.config.* tools', () => {
      const tool = createTestTool('bit.config.get');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('platform/config');
      expect(namespaces).toContain('configuration');
    });

    it('should assign platform/flags namespaces to bit.flags.* tools', () => {
      const tool = createTestTool('bit.flags.set');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('platform/flags');
      expect(namespaces).toContain('feature-flags');
    });

    it('should assign platform/logging namespaces to bit.log.* tools', () => {
      const tool = createTestTool('bit.log.setLevel');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('platform/logging');
      expect(namespaces).toContain('logging');
    });

    it('should assign platform/monitoring namespaces to monitoring tools', () => {
      const tools = ['bit.info', 'bit.health', 'bit.readiness'];

      for (const toolName of tools) {
        const tool = createTestTool(toolName);
        const namespaces = (registry as any).assignNamespaces(tool);

        expect(namespaces).toContain('platform/monitoring');
        expect(namespaces).toContain('monitoring');
      }
    });

    it('should assign platform/lifecycle namespaces to lifecycle tools', () => {
      const tools = ['bit.drain', 'bit.shutdown', 'bit.restart'];

      for (const toolName of tools) {
        const tool = createTestTool(toolName);
        const namespaces = (registry as any).assignNamespaces(tool);

        expect(namespaces).toContain('platform/lifecycle');
      }
    });
  });

  describe('Admin tool namespaces (tool.*, model.*, composition.* prefixes)', () => {
    it('should assign platform/tools namespaces to tool.* tools', () => {
      const tool = createTestTool('tool.register');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('platform/tools');
      expect(namespaces).toContain('platform/admin');
      expect(namespaces).toContain('admin');
      expect(namespaces).toContain('tooling');
    });

    it('should assign platform/models namespaces to model.* tools', () => {
      const tool = createTestTool('model.register');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('platform/models');
      expect(namespaces).toContain('platform/admin');
      expect(namespaces).toContain('admin');
      expect(namespaces).toContain('ai/models');
    });

    it('should assign platform/compositions namespaces to composition.* tools', () => {
      const tool = createTestTool('composition.register');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('platform/compositions');
      expect(namespaces).toContain('platform/admin');
      expect(namespaces).toContain('admin');
      expect(namespaces).toContain('tooling');
    });
  });

  describe('Domain tools (MCP/composition source)', () => {
    it('should assign domain namespace to MCP tools', () => {
      const tool = createTestTool('example.tool', 'mcp');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('domain');
    });

    it('should assign creative/image namespaces to image generation tools', () => {
      const tool = createTestTool('image.generate', 'mcp', 'Generate an image using AI');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('domain');
      expect(namespaces).toContain('domain/creative');
      expect(namespaces).toContain('domain/image');
      expect(namespaces).toContain('creative/image');
      expect(namespaces).toContain('ai/generation');
    });

    it('should assign streaming namespaces to OBS tools', () => {
      const tool = createTestTool('obs.setScene', 'mcp', 'Set OBS scene');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('domain');
      expect(namespaces).toContain('domain/streaming');
      expect(namespaces).toContain('platforms/obs');
      expect(namespaces).toContain('video/production');
    });

    it('should assign video namespaces (not streaming) to video processing tools', () => {
      const tool = createTestTool('video.trim', 'mcp', 'Trim video file');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('domain');
      expect(namespaces).toContain('domain/video');
      expect(namespaces).toContain('creative/video');
      expect(namespaces).not.toContain('domain/streaming');
    });

    it('should assign storytelling namespaces to story tools', () => {
      const tool = createTestTool('story.createPlot', 'mcp', 'Create story plot');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('domain');
      expect(namespaces).toContain('domain/creative');
      expect(namespaces).toContain('domain/storytelling');
      expect(namespaces).toContain('creative/writing');
    });

    it('should assign data/analytics namespaces to data tools', () => {
      const tool = createTestTool('data.query', 'mcp', 'Query analytics data');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('domain');
      expect(namespaces).toContain('domain/data');
      expect(namespaces).toContain('domain/analytics');
    });

    it('should keep just domain namespace for tools with no semantic match', () => {
      const tool = createTestTool('custom.tool', 'mcp', 'Custom tool with no keywords');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toEqual(['domain']);
    });
  });

  describe('Edge cases and fallback', () => {
    it('should assign uncategorized to tools with empty canonicalName', () => {
      const tool = createTestTool('', 'mcp');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toEqual(['uncategorized']);
    });

    it('should assign uncategorized to tools with whitespace-only canonicalName', () => {
      const tool = createTestTool('   ', 'mcp');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toEqual(['uncategorized']);
    });

    it('should assign uncategorized to tools that do not match any rules', () => {
      const tool = createTestTool('unknown.tool', 'unknown' as any);
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('uncategorized');
    });

    it('should remove duplicate namespaces', () => {
      // Tool matching multiple categories
      const tool = createTestTool('image.story.generate', 'mcp', 'Generate image for story narrative');
      const namespaces = (registry as any).assignNamespaces(tool);

      // domain/creative should appear only once
      const creativeCount = namespaces.filter((ns: string) => ns === 'domain/creative').length;
      expect(creativeCount).toBe(1);
    });

    it('should use description for semantic categorization if name does not match', () => {
      const tool = createTestTool('custom.tool', 'mcp', 'Generate images using AI');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces).toContain('domain/creative');
      expect(namespaces).toContain('domain/image');
    });

    it('should always return at least one namespace', () => {
      const tool = createTestTool('', 'unknown' as any, '');
      const namespaces = (registry as any).assignNamespaces(tool);

      expect(namespaces.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Namespace deduplication', () => {
    it('should return unique namespaces only', () => {
      const tool = createTestTool('bit.config.get');
      const namespaces = (registry as any).assignNamespaces(tool);
      const uniqueNamespaces = Array.from(new Set(namespaces));

      expect(namespaces.length).toBe(uniqueNamespaces.length);
    });
  });
});
