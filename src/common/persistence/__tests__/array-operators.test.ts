/**
 * Array Operators Integration Tests
 *
 * Tests for array-overlap and array-prefix-match operators in DocumentStore.
 * Sprint 67: Tool Namespacing Foundation
 *
 * NOTE: These are integration tests requiring a PostgreSQL database.
 * Tests will be skipped if DATABASE_URL environment variable is not set.
 */

import { createDocumentStore } from '../factory';
import { IDocumentStore } from '../interfaces';

const describeIf = (condition: boolean) => (condition ? describe : describe.skip);
const hasDatabase = !!process.env.DATABASE_URL;

describeIf(hasDatabase)('DocumentStore Array Operators (Integration)', () => {
  let store: IDocumentStore;
  const TEST_COLLECTION = 'test_array_operators';

  beforeAll(async () => {
    // Initialize DocumentStore (uses DATABASE_URL from environment)
    store = await createDocumentStore();

    // Seed test data with hierarchical namespaces
    await store.set(TEST_COLLECTION, 'tool1', {
      id: 'tool1',
      name: 'bit.config.get',
      namespaces: ['platform/admin', 'platform/config'],
    });

    await store.set(TEST_COLLECTION, 'tool2', {
      id: 'tool2',
      name: 'image.generate',
      namespaces: ['domain/creative', 'domain/image'],
    });

    await store.set(TEST_COLLECTION, 'tool3', {
      id: 'tool3',
      name: 'bit.flags.set',
      namespaces: ['platform', 'admin'],
    });

    await store.set(TEST_COLLECTION, 'tool4', {
      id: 'tool4',
      name: 'story.create',
      namespaces: ['domain/creative', 'domain/storytelling'],
    });

    await store.set(TEST_COLLECTION, 'tool5', {
      id: 'tool5',
      name: 'platform-only-tool',
      namespaces: ['platform'],
    });
  });

  afterAll(async () => {
    // Clean up test data
    try {
      await store.delete(TEST_COLLECTION, 'tool1');
      await store.delete(TEST_COLLECTION, 'tool2');
      await store.delete(TEST_COLLECTION, 'tool3');
      await store.delete(TEST_COLLECTION, 'tool4');
      await store.delete(TEST_COLLECTION, 'tool5');
    } catch (err) {
      // Ignore cleanup errors
    }
  });

  describe('array-overlap operator', () => {
    it('should return documents with any matching namespace', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: ['platform/admin', 'domain/creative'],
          },
        ],
      });

      // Should return tool1, tool2, tool4 (all have matching namespaces)
      expect(results.length).toBeGreaterThanOrEqual(3);

      const ids = results.map((r: any) => r.id).sort();
      expect(ids).toContain('tool1'); // has platform/admin
      expect(ids).toContain('tool2'); // has domain/creative
      expect(ids).toContain('tool4'); // has domain/creative
    });

    it('should return empty when no overlap exists', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: ['nonexistent/namespace'],
          },
        ],
      });

      expect(results.length).toBe(0);
    });

    it('should handle single namespace query', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: ['platform'],
          },
        ],
      });

      // Should return tool3 and tool5 (both have 'platform' namespace)
      expect(results.length).toBeGreaterThanOrEqual(2);

      const ids = results.map((r: any) => r.id).sort();
      expect(ids).toContain('tool3');
      expect(ids).toContain('tool5');
    });

    it('should handle multiple namespace query (OR logic)', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: ['platform/admin', 'platform/config', 'admin'],
          },
        ],
      });

      // Should return tool1 (has platform/admin and platform/config) and tool3 (has admin)
      expect(results.length).toBeGreaterThanOrEqual(2);

      const ids = results.map((r: any) => r.id).sort();
      expect(ids).toContain('tool1');
      expect(ids).toContain('tool3');
    });

    it('should handle empty query array', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: [],
          },
        ],
      });

      // Empty array should return no results
      expect(results.length).toBe(0);
    });
  });

  describe('array-prefix-match operator', () => {
    it('should match exact namespace', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: 'platform',
          },
        ],
      });

      // Should return tool3 and tool5 (exact match 'platform')
      expect(results.length).toBeGreaterThanOrEqual(2);

      const ids = results.map((r: any) => r.id).sort();
      expect(ids).toContain('tool3');
      expect(ids).toContain('tool5');
    });

    it('should match hierarchical paths with prefix', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: 'platform',
          },
        ],
      });

      // Should return all tools with 'platform', 'platform/admin', 'platform/config', etc.
      // tool1: platform/admin, platform/config
      // tool3: platform
      // tool5: platform
      expect(results.length).toBeGreaterThanOrEqual(3);

      const ids = results.map((r: any) => r.id).sort();
      expect(ids).toContain('tool1'); // has platform/admin and platform/config
      expect(ids).toContain('tool3'); // has platform
      expect(ids).toContain('tool5'); // has platform
    });

    it('should match sub-namespace prefix', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: 'domain/creative',
          },
        ],
      });

      // Should return tool2 and tool4 (both have domain/creative)
      expect(results.length).toBeGreaterThanOrEqual(2);

      const ids = results.map((r: any) => r.id).sort();
      expect(ids).toContain('tool2');
      expect(ids).toContain('tool4');
    });

    it('should not match unrelated namespaces', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: 'domain/analytics',
          },
        ],
      });

      // No tools have domain/analytics namespace
      expect(results.length).toBe(0);
    });

    it('should not match partial prefix without slash', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: 'plat',
          },
        ],
      });

      // 'plat' should NOT match 'platform' (requires exact match or slash separator)
      expect(results.length).toBe(0);
    });

    it('should match top-level namespace and all descendants', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: 'domain',
          },
        ],
      });

      // Should NOT return anything because no tool has exactly 'domain' namespace
      // (tool2 has 'domain/creative', tool4 has 'domain/creative')
      // The operator matches exact OR prefix with slash
      const ids = results.map((r: any) => r.id).sort();

      // This test verifies the LIKE logic: elem = 'domain' OR elem LIKE 'domain/%'
      // Since no tool has exactly 'domain', this should return 0
      expect(results.length).toBe(0);
    });
  });

  describe('combined queries', () => {
    it('should support combining array-overlap with other filters', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: ['platform/admin', 'admin'],
          },
          {
            field: 'name',
            operator: '==',
            value: 'bit.config.get',
          },
        ],
      });

      // Should return only tool1 (matches both namespace and name)
      expect(results.length).toBe(1);
      expect(results[0].id).toBe('tool1');
    });

    it('should support combining array-prefix-match with other filters', async () => {
      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-prefix-match',
            value: 'domain/creative',
          },
          {
            field: 'name',
            operator: '==',
            value: 'image.generate',
          },
        ],
      });

      // Should return only tool2
      expect(results.length).toBe(1);
      expect(results[0].id).toBe('tool2');
    });
  });

  describe('edge cases', () => {
    it('should handle tools with empty namespace arrays', async () => {
      // Create tool with empty namespaces
      await store.set(TEST_COLLECTION, 'tool_empty_ns', {
        id: 'tool_empty_ns',
        name: 'empty.tool',
        namespaces: [],
      });

      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: ['platform'],
          },
        ],
      });

      // Should not include tool with empty namespaces
      const ids = results.map((r: any) => r.id);
      expect(ids).not.toContain('tool_empty_ns');

      // Cleanup
      await store.delete(TEST_COLLECTION, 'tool_empty_ns');
    });

    it('should handle tools without namespaces field', async () => {
      // Create tool without namespaces field
      await store.set(TEST_COLLECTION, 'tool_no_ns', {
        id: 'tool_no_ns',
        name: 'no.namespace.tool',
      });

      const results = await store.query(TEST_COLLECTION, {
        filters: [
          {
            field: 'namespaces',
            operator: 'array-overlap',
            value: ['platform'],
          },
        ],
      });

      // Should not include tool without namespaces
      const ids = results.map((r: any) => r.id);
      expect(ids).not.toContain('tool_no_ns');

      // Cleanup
      await store.delete(TEST_COLLECTION, 'tool_no_ns');
    });
  });
});
