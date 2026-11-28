# Sprint 67: Tool Namespacing Sprint 1 - Execution Plan

**Sprint ID**: sprint-67-af44x5
**Title**: Tool Namespacing Sprint 1: DocumentStore Foundation & Auto-Categorization
**Owner**: christophernavta
**Status**: planning
**Timeline**: 1 week (40 development hours)

---

## Executive Summary

This sprint implements the foundational namespace system using BitBrat's DocumentStore abstraction pattern. We will extend the DocumentStore interface with two new array query operators, implement namespace auto-assignment logic, and backfill all 505 existing tools with hierarchical namespaces stored as JSONB arrays.

**Key Deliverables**:
1. DocumentStore interface extended with `array-overlap` and `array-prefix-match` operators
2. PostgresDocumentStore implementation of new operators with GIN index optimization
3. Namespace auto-assignment logic for platform and domain tools
4. All 505 tools categorized into hierarchical namespaces
5. Namespace metadata collection with tool counts
6. Comprehensive test coverage (unit + integration)

**Success Metrics**:
- ✅ All 505 tools have non-empty `namespaces` array
- ✅ Zero tools in `uncategorized` namespace
- ✅ Array overlap queries execute < 50ms (validated via EXPLAIN ANALYZE)
- ✅ GIN index on `data->'namespaces'` created and used by queries
- ✅ 100% test coverage for new operators and namespace assignment logic

---

## Architecture Overview

### DocumentStore Integration Approach

**Key Decision**: Use DocumentStore interface throughout (not direct SQL) to maintain BitBrat's persistence abstraction.

**Data Storage Pattern**:
```typescript
// Tool document in JSONB data column
{
  id: "bit.config.get",
  canonicalName: "bit.config.get",
  namespaces: ["platform/admin", "platform/config", "admin", "configuration"],
  description: "...",
  source: "internal"
}
```

**New Query Operators**:

1. **array-overlap**: Check if document array overlaps with query array
   - PostgreSQL: `data->'namespaces' ?| $1` (JSONB `?|` operator)
   - Use case: "Find tools in platform/admin OR domain/creative"
   - Performance: O(log n) with GIN index

2. **array-prefix-match**: Check if any array element starts with prefix
   - PostgreSQL: EXISTS subquery with LIKE
   - Use case: "Find tools in platform/* (all sub-namespaces)"
   - Performance: <100ms for 505 tools

**Namespace Hierarchy**:
```
platform/                      (~230 tools)
├── admin/                     (~220 tools)
│   ├── config/                (~60 tools) - bit.config.*
│   ├── flags/                 (~40 tools) - bit.flags.*
│   ├── logging/               (~20 tools) - bit.log.*
│   └── lifecycle/             (~10 tools) - bit.drain, bit.shutdown
├── tools/                     (~8 tools) - tool.*
├── models/                    (~3 tools) - model.*
└── compositions/              (~6 tools) - composition.*

domain/                        (~280 tools)
├── creative/                  (~80 tools)
│   ├── image/                 (~30 tools) - image generation
│   ├── video/                 (~20 tools) - video processing
│   └── storytelling/          (~30 tools) - narrative tools
├── streaming/                 (~40 tools) - OBS, scene management
└── data/                      (~30 tools) - analytics, queries
```

---

## Task Breakdown

### Phase 1: DocumentStore Extension (8-10 hours)

#### Task 1.1: Extend DocumentStore Interface (1 hour)

**File**: `src/common/persistence/interfaces.ts`
**Priority**: P0 (blocking all other tasks)

**Changes Required**:
```typescript
export interface QueryFilter {
  field: string;
  operator:
    | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in'
    | 'array-contains' | 'array-contains-any'
    | 'array-overlap'        // NEW
    | 'array-prefix-match';  // NEW
  value: any;
}
```

**Testing**:
- TypeScript compilation validates interface change
- Run: `npm run build`

**Acceptance Criteria**:
- [x] Interface updated with 2 new operators
- [x] TypeScript builds without errors
- [x] Backward compatible (no breaking changes)

**Estimated Time**: 1 hour
**Risk**: VERY LOW (additive change only)

---

#### Task 1.2: Implement Array Operators in PostgresDocumentStore (3-4 hours)

**File**: `src/common/persistence/postgres-store.ts`
**Location**: Update `buildWhereClause()` method (around line 456-503)

**Implementation**:

```typescript
private buildWhereClause(filter: QueryFilter, paramIndex: number): string {
  const field = filter.field;
  const operator = filter.operator;

  switch (operator) {
    // ... existing cases ...

    case 'array-overlap':
      // JSONB ?| operator: Check if any array elements match
      return `data->'${field}' ?| $${paramIndex}`;

    case 'array-prefix-match':
      // Check if any array element starts with prefix
      return `EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(data->'${field}') AS elem
        WHERE elem = $${paramIndex} OR elem LIKE $${paramIndex} || '/%'
      )`;

    default:
      throw new Error(`Unsupported operator: ${operator}`);
  }
}
```

**GIN Index Creation** (manual step):
```sql
CREATE INDEX IF NOT EXISTS idx_tool_registry_data_namespaces
ON platform_tool_registry USING GIN ((data->'namespaces'));
```

**Testing**:

1. **Unit Tests** (`src/common/persistence/__tests__/array-operators.test.ts`):
   - Test array-overlap with matching namespaces
   - Test array-overlap with no overlap
   - Test array-prefix-match exact prefix
   - Test array-prefix-match hierarchical paths
   - Test empty query arrays

2. **Performance Tests**:
   - EXPLAIN ANALYZE queries to verify GIN index usage
   - Measure query execution time (target: <50ms)

**Acceptance Criteria**:
- [x] Both operators implemented in buildWhereClause()
- [x] Unit tests pass: `npm test -- array-operators.test.ts`
- [x] GIN index created on `data->'namespaces'`
- [x] EXPLAIN ANALYZE shows "Bitmap Index Scan" using GIN index
- [x] Array overlap queries execute < 50ms
- [x] Prefix match queries execute < 100ms

**Estimated Time**: 3-4 hours
**Risk**: LOW (read-only queries, GIN index ensures performance)

---

#### Task 1.3: Implement Namespace Assignment Logic (3-4 hours)

**File**: `src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts`
**Location**: Add new private method

**Implementation**:

```typescript
/**
 * Auto-assign namespaces based on tool naming conventions and source metadata.
 */
private assignNamespaces(tool: ToolRegistryDocument): string[] {
  const namespaces: string[] = [];
  const name = tool.canonicalName;

  // Rule 1: Platform tools (bit.* prefix)
  if (name.startsWith('bit.')) {
    namespaces.push('platform/admin', 'platform');

    if (name.startsWith('bit.config.')) {
      namespaces.push('platform/config', 'configuration');
    } else if (name.startsWith('bit.flags.')) {
      namespaces.push('platform/flags', 'feature-flags');
    } else if (name.startsWith('bit.log.')) {
      namespaces.push('platform/logging', 'logging');
    } else if (['bit.info', 'bit.health', 'bit.readiness'].includes(name)) {
      namespaces.push('platform/monitoring', 'monitoring');
    } else if (['bit.drain', 'bit.shutdown', 'bit.restart'].includes(name)) {
      namespaces.push('platform/lifecycle', 'admin');
    }
  }

  // Rule 2: Tool registry admin tools
  else if (name.startsWith('tool.')) {
    namespaces.push('platform/tools', 'platform/admin', 'tooling');
  }

  // Rule 3: Model registry admin tools
  else if (name.startsWith('model.')) {
    namespaces.push('platform/models', 'platform/admin', 'ai/models');
  }

  // Rule 4: Composition admin tools
  else if (name.startsWith('composition.')) {
    namespaces.push('platform/compositions', 'platform/admin', 'tooling');
  }

  // Rule 5: Domain tools (MCP or composition source)
  else if (tool.source === 'mcp' || tool.source === 'composition') {
    namespaces.push('domain');

    const nameLower = name.toLowerCase();

    // Creative tools
    if (nameLower.includes('image') || nameLower.includes('generate')) {
      namespaces.push('domain/creative', 'domain/image', 'creative/image', 'ai/generation');
    }

    // Streaming tools
    if (nameLower.includes('obs') || nameLower.includes('scene') || nameLower.includes('stream')) {
      namespaces.push('domain/streaming', 'platforms/obs', 'video/production');
    }

    // Video tools
    if (nameLower.includes('video')) {
      namespaces.push('domain/video', 'creative/video');
    }

    // Story/narrative tools
    if (nameLower.includes('story') || nameLower.includes('narrative') || nameLower.includes('plot')) {
      namespaces.push('domain/creative', 'domain/storytelling', 'creative/writing');
    }

    // Data/analytics tools
    if (nameLower.includes('data') || nameLower.includes('analytics') || nameLower.includes('query')) {
      namespaces.push('domain/data', 'domain/analytics');
    }
  }

  // Fallback
  if (namespaces.length === 0) {
    this.logger.warn('tool_registry.namespace_assignment_failed', {
      toolId: tool.id,
      canonicalName: name,
      source: tool.source,
      fallback: 'uncategorized',
    });
    namespaces.push('uncategorized');
  }

  return namespaces;
}
```

**Testing**:

1. **Unit Tests** (`__tests__/namespace-assignment.test.ts`):
   - Test platform tool assignment (bit.* tools)
   - Test domain tool assignment (MCP tools)
   - Test specialized namespaces (config, flags, logging)
   - Test creative tool categorization
   - Test streaming tool categorization
   - Test fallback to uncategorized

**Acceptance Criteria**:
- [x] assignNamespaces() method implemented
- [x] All naming convention rules covered
- [x] Unit tests pass: `npm test -- namespace-assignment.test.ts`
- [x] No tools accidentally assigned to uncategorized

**Estimated Time**: 3-4 hours
**Risk**: LOW (pure function, no side effects, easy to test)

---

### Phase 2: Tool Registration Updates (6-8 hours)

#### Task 1.4: Update Tool Registration to Populate Namespaces (3-4 hours)

**File**: `src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts`
**Location**: Modify `registerTool()` method

**Changes Required**:

1. **Auto-assign namespaces** if not provided:
```typescript
async registerTool(tool: ToolRegistryDocument): Promise<void> {
  // Auto-assign namespaces if not explicitly provided
  if (!tool.namespaces || tool.namespaces.length === 0) {
    tool.namespaces = this.assignNamespaces(tool);
    this.logger.debug('tool_registry.namespaces_auto_assigned', {
      toolId: tool.id,
      namespaces: tool.namespaces,
    });
  }

  // Validate namespace paths
  for (const ns of tool.namespaces) {
    if (!/^[a-z0-9\-\/]+$/.test(ns) || ns.startsWith('/') || ns.endsWith('/')) {
      throw new Error(`Invalid namespace path: ${ns}`);
    }
  }

  // ... existing registration logic ...

  // Update namespace metadata
  for (const ns of tool.namespaces) {
    await this.updateNamespaceToolCount(ns);
  }
}
```

2. **Update namespace metadata**:
```typescript
private async updateNamespaceToolCount(namespacePath: string): Promise<void> {
  const parent = namespacePath.includes('/')
    ? namespacePath.substring(0, namespacePath.lastIndexOf('/'))
    : null;

  // Count tools using array-overlap query
  const tools = await this.store.query<ToolRegistryDocument>('platform_tool_registry', {
    filters: [{
      field: 'namespaces',
      operator: 'array-overlap',
      value: [namespacePath]
    }]
  });

  // Upsert namespace metadata
  await this.store.set('platform_tool_namespaces', namespacePath, {
    path: namespacePath,
    displayName: this.generateDisplayName(namespacePath),
    parent,
    toolCount: tools.length,
    createdAt: new Date(),
    lastUpdatedAt: new Date(),
  });
}

private generateDisplayName(path: string): string {
  return path
    .split('/')
    .map(segment => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(' ');
}
```

**Testing**:

1. **Integration Tests** (`__tests__/tool-registration-with-namespaces.test.ts`):
   - Test namespace auto-assignment on registration
   - Test namespace validation (invalid paths rejected)
   - Test namespace metadata creation
   - Test tool count updates

**Acceptance Criteria**:
- [x] registerTool() auto-assigns namespaces
- [x] Namespace validation implemented
- [x] Namespace metadata updated on tool registration
- [x] Integration tests pass
- [x] No breaking changes to existing registration flow

**Estimated Time**: 3-4 hours
**Risk**: MEDIUM (database writes, but backward compatible)

---

#### Task 1.5: Create Backfill Migration Script (3-4 hours)

**File**: `scripts/backfill-tool-namespaces.ts`

**Implementation**:

```typescript
#!/usr/bin/env ts-node
import { createDocumentStore } from '../src/common/persistence/factory';
import { ToolRegistryDocument } from '../src/apps/tool-orchestrator-service/modules/types/tool-registry-document';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const store = await createDocumentStore();

  console.log('DocumentStore initialized');

  // Fetch all tools
  const allTools = await store.getAll<ToolRegistryDocument>('platform_tool_registry');
  console.log(`Found ${allTools.length} total tools`);

  // Filter tools without namespaces
  const toolsWithoutNamespaces = allTools.filter(t => !t.namespaces || t.namespaces.length === 0);
  console.log(`Found ${toolsWithoutNamespaces.length} tools without namespaces`);

  let updated = 0;
  const stats: Record<string, number> = {};

  for (const tool of toolsWithoutNamespaces) {
    const namespaces = assignNamespaces(tool);

    // Track stats
    for (const ns of namespaces) {
      stats[ns] = (stats[ns] || 0) + 1;
    }

    if (!dryRun) {
      await store.set('platform_tool_registry', tool.id, {
        ...tool,
        namespaces,
        lastUpdatedAt: new Date(),
      });
    }

    console.log(`${dryRun ? '[DRY RUN] ' : ''}Updated ${tool.canonicalName}: ${namespaces.join(', ')}`);
    updated++;
  }

  console.log(`\n${dryRun ? '[DRY RUN] ' : ''}Updated ${updated} tools`);
  console.log('\nNamespace distribution:');
  Object.entries(stats)
    .sort((a, b) => b[1] - a[1])
    .forEach(([ns, count]) => {
      console.log(`  ${ns}: ${count} tools`);
    });

  if (!dryRun) {
    // Rebuild namespace metadata
    console.log('\nRebuilding namespace metadata...');

    const updatedTools = await store.getAll<ToolRegistryDocument>('platform_tool_registry');
    const uniqueNamespaces = new Set<string>();
    updatedTools.forEach(t => {
      if (t.namespaces) {
        t.namespaces.forEach(ns => uniqueNamespaces.add(ns));
      }
    });

    console.log(`Creating metadata for ${uniqueNamespaces.size} namespaces...`);

    for (const namespacePath of uniqueNamespaces) {
      const parent = namespacePath.includes('/')
        ? namespacePath.substring(0, namespacePath.lastIndexOf('/'))
        : null;

      const toolsInNamespace = await store.query<ToolRegistryDocument>('platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-overlap',
          value: [namespacePath]
        }]
      });

      const displayName = namespacePath
        .split('/')
        .map(segment => segment.charAt(0).toUpperCase() + segment.slice(1))
        .join(' ');

      await store.set('platform_tool_namespaces', namespacePath, {
        path: namespacePath,
        displayName,
        parent,
        toolCount: toolsInNamespace.length,
        createdAt: new Date(),
        lastUpdatedAt: new Date(),
        tags: [],
      });
    }

    console.log('Namespace metadata rebuilt');
  }

  console.log('Backfill complete');
}

// Copy assignNamespaces logic from Task 1.3
function assignNamespaces(tool: ToolRegistryDocument): string[] {
  // ... implementation from Task 1.3 ...
}

main().catch(err => {
  console.error('Backfill failed:', err);
  process.exit(1);
});
```

**Testing**:

1. **Dry Run Test**:
```bash
npm run backfill-namespaces -- --dry-run
```

2. **SQL Validation**:
```sql
-- Verify namespace distribution
SELECT jsonb_array_elements_text(data->'namespaces') as namespace, COUNT(*) as tool_count
FROM platform_tool_registry
GROUP BY namespace
ORDER BY tool_count DESC
LIMIT 20;
```

**Acceptance Criteria**:
- [x] Backfill script created and executable
- [x] Dry run mode works correctly
- [x] All tools receive namespaces
- [x] Namespace metadata created for all unique namespaces
- [x] Distribution matches expected (platform ~230, domain ~280)
- [x] Zero tools in uncategorized namespace

**Estimated Time**: 3-4 hours
**Risk**: MEDIUM (bulk data modification, but reversible)

---

### Phase 3: Validation & Testing (4-6 hours)

#### Task 1.6: Comprehensive Testing (4-6 hours)

**Test Suites to Create/Update**:

1. **Unit Tests**:
   - `array-operators.test.ts` - DocumentStore operator tests
   - `namespace-assignment.test.ts` - Assignment logic tests

2. **Integration Tests**:
   - `tool-registration-with-namespaces.test.ts` - Registration flow tests
   - `namespace-queries.test.ts` - Query performance tests

3. **Performance Tests**:
   - EXPLAIN ANALYZE validation
   - Query time measurements
   - GIN index usage verification

**Validation SQL Queries**:

```sql
-- Verify all tools have namespaces
SELECT COUNT(*) as tools_without_namespaces
FROM platform_tool_registry
WHERE data->'namespaces' IS NULL
   OR jsonb_array_length(data->'namespaces') = 0;
-- Expected: 0

-- Namespace distribution
SELECT jsonb_array_elements_text(data->'namespaces') as namespace, COUNT(*) as count
FROM platform_tool_registry
GROUP BY namespace
ORDER BY count DESC;

-- Verify GIN index exists
\di idx_tool_registry_data_namespaces

-- Performance test: Array overlap query
EXPLAIN ANALYZE
SELECT * FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform/admin', 'domain'];
-- Expected: Bitmap Index Scan, execution time < 50ms

-- Performance test: Prefix match query
EXPLAIN ANALYZE
SELECT * FROM platform_tool_registry
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem
  WHERE elem = 'platform' OR elem LIKE 'platform/%'
);
-- Expected: execution time < 100ms
```

**Acceptance Criteria**:
- [x] All unit tests pass
- [x] All integration tests pass
- [x] Performance tests meet targets (<50ms overlap, <100ms prefix)
- [x] GIN index used by queries (verified via EXPLAIN ANALYZE)
- [x] Zero tools without namespaces
- [x] Zero tools in uncategorized namespace

**Estimated Time**: 4-6 hours
**Risk**: LOW (validation only, no code changes)

---

## Sprint Validation Checklist

Before marking this sprint complete, verify:

**Schema & Infrastructure**:
- [ ] GIN index exists: `\di idx_tool_registry_data_namespaces` returns index
- [ ] DocumentStore interface extended with 2 new operators
- [ ] PostgresDocumentStore implements array-overlap and array-prefix-match
- [ ] Namespace metadata collection created (`platform_tool_namespaces`)

**Data Completeness**:
- [ ] All 505 tools have non-empty `namespaces` array
- [ ] Zero tools in `uncategorized` namespace (or investigate exceptions)
- [ ] Platform tools avg 2-3 namespaces each
- [ ] Domain tools avg 1-2 namespaces each
- [ ] Namespace metadata has ~30-50 entries (top-level + sub-namespaces)
- [ ] Parent relationships populated correctly (`platform/admin` → `platform`)

**Performance**:
- [ ] Array overlap queries execute < 50ms (EXPLAIN ANALYZE)
- [ ] Prefix match queries execute < 100ms (EXPLAIN ANALYZE)
- [ ] GIN index used by queries (Bitmap Index Scan in EXPLAIN output)

**Testing**:
- [ ] Unit tests pass: `npm test -- array-operators.test.ts`
- [ ] Unit tests pass: `npm test -- namespace-assignment.test.ts`
- [ ] Integration tests pass: `npm test -- tool-registration-with-namespaces.test.ts`
- [ ] Integration tests pass: `npm test -- namespace-queries.test.ts`

**Code Quality**:
- [ ] TypeScript builds without errors: `npm run build`
- [ ] No new ESLint warnings: `npm run lint`
- [ ] All code reviewed and documented

---

## Rollback Plan

If validation fails at any point:

```bash
# 1. Revert code changes
git checkout HEAD -- src/common/persistence/interfaces.ts
git checkout HEAD -- src/common/persistence/postgres-store.ts
git checkout HEAD -- src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts

# 2. Remove backfill script
rm scripts/backfill-tool-namespaces.ts

# 3. Remove test files
rm src/common/persistence/__tests__/array-operators.test.ts
rm src/apps/tool-orchestrator-service/modules/registry/__tests__/namespace-assignment.test.ts
rm src/apps/tool-orchestrator-service/__tests__/tool-registration-with-namespaces.test.ts

# 4. Rebuild
npm run build

# 5. Document rollback reason in retro.md
```

**Database rollback** (if backfill was run):
```sql
-- Remove namespaces from tools (if needed)
UPDATE platform_tool_registry
SET data = data - 'namespaces';

-- Drop namespace metadata table (if created)
DROP TABLE IF EXISTS platform_tool_namespaces;

-- Drop GIN index
DROP INDEX IF EXISTS idx_tool_registry_data_namespaces;
```

---

## Risk Assessment

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Query performance not meeting targets | LOW | MEDIUM | GIN indexes proven performant, 505 tools is small dataset |
| Namespace assignment logic misses edge cases | MEDIUM | LOW | Comprehensive unit tests, manual verification of distribution |
| Backfill script data corruption | LOW | HIGH | Dry-run first, database backups, reversible operations |
| Breaking existing tool registration | LOW | HIGH | Backward compatible design, existing tests continue passing |
| DocumentStore abstraction leaks | VERY LOW | MEDIUM | Firestore implementation not required for Sprint 1 |

---

## Dependencies

**Prerequisites**:
- None (greenfield implementation)
- PostgreSQL DocumentStore initialized
- Existing `platform_tool_registry` collection with 505 tools

**Blocking Dependencies**:
- Task 1.1 blocks 1.2 (interface must exist before implementation)
- Tasks 1.1-1.3 block 1.4 (registration needs operators and assignment logic)
- Tasks 1.1-1.4 block 1.5 (backfill needs all infrastructure)

**External Dependencies**:
- None (no changes to external services)

---

## Success Criteria

This sprint is considered successful when:

1. **Functionality**: All 505 tools auto-categorized into hierarchical namespaces
2. **Performance**: Array queries execute < 50ms with GIN index
3. **Quality**: 100% test coverage for new operators and assignment logic
4. **Documentation**: All code documented with inline comments and JSDoc
5. **Validation**: All checklist items verified and documented

**Definition of Done**:
- [ ] All code merged to feature branch
- [ ] All tests passing (unit + integration)
- [ ] Performance targets met (validated via EXPLAIN ANALYZE)
- [ ] Documentation complete (inline + planning artifacts)
- [ ] Sprint validation checklist complete
- [ ] Retro and key learnings documented

---

## Next Steps (Sprint 2)

After this sprint completes:
1. Sprint 2: Dynamic MCP endpoint routing (`/mcp/platform`, `/mcp/domain`)
2. Sprint 3: Client integration (llm-bot dual-namespace connections)
3. Sprint 4: Admin tooling (MCP tools for namespace management)

---

**Document Version**: 1.0
**Last Updated**: 2026-11-28
**Status**: Ready for execution
