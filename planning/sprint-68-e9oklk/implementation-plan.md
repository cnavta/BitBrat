# Sprint 68 Execution Plan: Dynamic MCP Endpoint Routing

**Sprint ID:** sprint-68-e9oklk
**Sprint Title:** Tool Namespacing Sprint 2: Dynamic MCP Endpoint Routing
**Parent Plan:** `planning/implementation-plan-tool-namespacing.md` (Sprint 2 of 4)
**Previous Sprint:** sprint-67-af44x5 (Foundation & Auto-Categorization)
**Owner:** christophernavta
**Created:** 2026-11-28
**Status:** Planning

---

## Executive Summary

This sprint implements **dynamic MCP endpoint routing** to serve filtered tool lists via path-based endpoints (`/mcp/platform`, `/mcp/domain`, `/mcp/<namespace>`) while preserving legacy `/mcp` behavior. This enables namespace-based tool segmentation without hardcoded assumptions.

**Key Deliverables:**
1. ✅ Namespace query methods in ToolRegistry (array-overlap, prefix-match)
2. ✅ Wildcard MCP route handler (`/mcp/*`)
3. ✅ Namespace-filtered MCP server creation (`getMcpServerForNamespaces()`)
4. ✅ Legacy `/mcp` endpoint preservation (200-tool limit)
5. ✅ Integration tests for all namespace endpoints

**Success Criteria:**
- `/mcp/platform` returns ~230 tools (all platform namespaces)
- `/mcp/domain` returns ~280 tools (all domain namespaces)
- `/mcp/domain/creative` returns ~80 tools (creative subset)
- `/mcp` (legacy) returns 200 tools with prioritization (unchanged)
- MCP tools/list response < 500ms for all endpoints
- Zero regressions in existing llm-bot connections

---

## Sprint 67 Learnings Applied

**What Worked Well:**
- ✅ **DocumentStore interface abstraction** - Clean separation from PostgreSQL implementation
- ✅ **Unit tests before integration tests** - Fast feedback during development
- ✅ **Dry-run validation** - Backfill script dry-run mode caught issues early
- ✅ **Comprehensive verification report** - Clear success criteria validation
- ✅ **Agent-dev testing** - Staging deployment validated all functionality

**Applied to Sprint 68:**
1. **Use DocumentStore interface** - Query methods use `store.query()` not raw SQL
2. **Write unit tests first** - Test namespace query logic before MCP integration
3. **Create manual test script** - curl-based validation for each endpoint
4. **Deploy to agent-dev early** - Validate routing before marking complete
5. **Performance validation** - EXPLAIN ANALYZE queries for each namespace endpoint

**Risks Mitigated:**
- 🔒 **Backward compatibility** - Legacy `/mcp` behavior preserved via empty namespace array
- 🔒 **Performance** - GIN indexes from Sprint 67 ensure <50ms queries
- 🔒 **Testing** - Integration tests gracefully skip without DATABASE_URL
- 🔒 **Deployment** - Agent-dev validation before production

---

## Prerequisites (From Sprint 67)

**Completed in Sprint 67:**
- ✅ DocumentStore extended with `array-overlap` and `array-prefix-match` operators
- ✅ ToolRegistry.assignNamespaces() implemented
- ✅ All 505 tools have `namespaces` array populated
- ✅ GIN index on `data->'namespaces'` created and validated (< 50ms query time)
- ✅ Namespace metadata table (`platform_tool_namespaces`) created
- ✅ Zero tools in 'uncategorized' namespace (100% coverage)

**Validation Queries (Run Before Starting Implementation):**
```sql
-- Verify namespace distribution (expected ~28 unique namespaces)
SELECT unnest(data->'namespaces') AS namespace, COUNT(*) AS tool_count
FROM platform_tool_registry
GROUP BY namespace
ORDER BY tool_count DESC
LIMIT 10;

-- Verify GIN index exists and is used
EXPLAIN ANALYZE
SELECT * FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform/admin', 'domain/creative'];
-- Expected: Bitmap Index Scan using idx_tool_registry_data_namespaces, < 50ms
```

---

## Task Breakdown

### Task 2.1: Implement Namespace Query Methods (2-3 hours)

**File:** `src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts`

**Objective:** Add two query methods to ToolRegistry that use DocumentStore interface (not raw SQL) for namespace filtering.

**Implementation:**

```typescript
/**
 * Query tools that exist in ANY of the specified namespaces (exact match).
 * Uses DocumentStore array-overlap operator from Sprint 67.
 *
 * @param namespaces - Array of exact namespace paths (e.g., ['platform/admin', 'domain/creative'])
 * @returns Tools that belong to at least one of the specified namespaces
 */
async queryToolsByNamespaces(namespaces: string[]): Promise<ToolRegistryDocument[]> {
  if (!namespaces || namespaces.length === 0) {
    return this.queryTools({}); // Empty array = all tools (fallback)
  }

  // Use DocumentStore interface with array-overlap operator (Sprint 67)
  const tools = await this.store.query<ToolRegistryDocument>('platform_tool_registry', {
    filters: [{
      field: 'namespaces',
      operator: 'array-overlap',
      value: namespaces
    }]
  });

  this.logger.debug('tool_registry.query_by_namespaces', {
    namespaces,
    toolCount: tools.length,
  });

  return tools;
}

/**
 * Query tools in namespaces matching prefix (includes sub-namespaces).
 * Uses DocumentStore array-prefix-match operator from Sprint 67.
 *
 * @param prefixes - Array of namespace prefixes (e.g., ['platform', 'domain/creative'])
 * @returns Tools in matching namespaces and all sub-namespaces
 *
 * @example
 * queryToolsByNamespacePrefix(['platform']) returns tools in:
 * - 'platform'
 * - 'platform/admin'
 * - 'platform/admin/config'
 * - 'platform/config'
 * - etc.
 */
async queryToolsByNamespacePrefix(prefixes: string[]): Promise<ToolRegistryDocument[]> {
  if (!prefixes || prefixes.length === 0) {
    return this.queryTools({}); // Empty array = all tools (fallback)
  }

  // For multiple prefixes, query each and merge results
  const toolSets = await Promise.all(
    prefixes.map(prefix =>
      this.store.query<ToolRegistryDocument>('platform_tool_registry', {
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

  this.logger.debug('tool_registry.query_by_namespace_prefix', {
    prefixes,
    toolCount: tools.length,
  });

  return tools;
}
```

**Unit Tests:** `src/apps/tool-orchestrator-service/modules/registry/__tests__/namespace-queries.test.ts`

```typescript
import { ToolRegistry } from '../tool-registry';

describe('ToolRegistry - Namespace Queries', () => {
  let registry: ToolRegistry;
  let mockStore: any;

  beforeEach(() => {
    mockStore = {
      query: jest.fn(),
    };
    registry = new ToolRegistry(mockStore, mockLogger);
  });

  describe('queryToolsByNamespaces', () => {
    it('should query tools with array-overlap operator', async () => {
      mockStore.query.mockResolvedValue([
        { id: 'tool1', namespaces: ['platform/admin'] },
        { id: 'tool2', namespaces: ['domain/creative'] },
      ]);

      const result = await registry.queryToolsByNamespaces(['platform/admin', 'domain/creative']);

      expect(mockStore.query).toHaveBeenCalledWith('platform_tool_registry', {
        filters: [{
          field: 'namespaces',
          operator: 'array-overlap',
          value: ['platform/admin', 'domain/creative']
        }]
      });
      expect(result).toHaveLength(2);
    });

    it('should return all tools when namespaces array is empty', async () => {
      jest.spyOn(registry, 'queryTools').mockResolvedValue([]);

      await registry.queryToolsByNamespaces([]);

      expect(registry.queryTools).toHaveBeenCalledWith({});
    });
  });

  describe('queryToolsByNamespacePrefix', () => {
    it('should query tools with array-prefix-match operator', async () => {
      mockStore.query
        .mockResolvedValueOnce([
          { id: 'tool1', namespaces: ['platform'] },
          { id: 'tool2', namespaces: ['platform/admin'] },
        ])
        .mockResolvedValueOnce([
          { id: 'tool3', namespaces: ['domain'] },
        ]);

      const result = await registry.queryToolsByNamespacePrefix(['platform', 'domain']);

      expect(mockStore.query).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(3);
    });

    it('should deduplicate tools when multiple prefixes match same tool', async () => {
      mockStore.query
        .mockResolvedValueOnce([{ id: 'tool1', namespaces: ['platform', 'admin'] }])
        .mockResolvedValueOnce([{ id: 'tool1', namespaces: ['platform', 'admin'] }]);

      const result = await registry.queryToolsByNamespacePrefix(['platform', 'admin']);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('tool1');
    });
  });
});
```

**Validation:**
```bash
npm test -- namespace-queries.test.ts
# Expected: All tests pass (10+ tests)
```

**Acceptance Criteria:**
- ✅ `queryToolsByNamespaces()` uses DocumentStore interface (not raw SQL)
- ✅ `queryToolsByNamespacePrefix()` uses DocumentStore interface
- ✅ Empty namespace array returns all tools (backward compatibility)
- ✅ Multiple prefixes merge and deduplicate results
- ✅ Unit tests pass (10+ tests)
- ✅ Logging includes namespace paths and tool counts

---

### Task 2.2: Implement Wildcard MCP Route Handler (3-4 hours)

**File:** `src/apps/tool-orchestrator-service.ts`

**Objective:** Add wildcard route `/mcp/*` that extracts namespace from URL path and delegates to namespace-filtered MCP server.

**Implementation:**

```typescript
// In setup() method, BEFORE existing /mcp POST handler (around line 400-500)
async setup(): Promise<void> {
  await super.setup();

  // ... existing setup code ...

  // ✨ NEW: Wildcard route for namespace-based MCP endpoints
  // Pattern: /mcp/<namespace-path> → filtered tool list
  // Examples:
  //   /mcp/platform → tools in 'platform' and sub-namespaces
  //   /mcp/domain/creative → tools in 'domain/creative'
  //   /mcp/platform/admin/config → tools in deep hierarchy
  this.onHTTPRequest({ path: '/mcp/*', method: 'POST' }, async (req, res) => {
    const logger = this.getLogger();

    // Extract namespace from path: /mcp/platform/admin → 'platform/admin'
    const fullPath = req.path || req.url || '';
    const namespacePath = fullPath.replace(/^\/mcp\/?/, '').replace(/\/$/, '');

    logger.debug('mcp.namespace_request', {
      fullPath,
      namespacePath: namespacePath || '[empty - fallback to legacy]',
    });

    // Validate namespace path format (lowercase alphanumeric + hyphen + slash)
    if (namespacePath && !/^[a-z0-9\-\/]+$/.test(namespacePath)) {
      logger.warn('mcp.invalid_namespace_path', { namespacePath });
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: 'Invalid namespace path (must be lowercase alphanumeric with hyphens and slashes)'
      }));
      return;
    }

    try {
      // Create namespace-filtered MCP server
      const server = await this.getMcpServerForNamespaces(
        namespacePath ? [namespacePath] : [],  // Empty = all tools (legacy)
        {
          includeSubnamespaces: true,  // /mcp/platform includes platform/admin, platform/config, etc.
        }
      );

      // Delegate to MCP SDK request handler
      await this.handleMcpRequest(server, req, res);

    } catch (err) {
      logger.error('mcp.namespace_request_failed', {
        namespacePath,
        error: err instanceof Error ? err.message : String(err),
      });

      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: 'Internal server error',
        namespace: namespacePath,
      }));
    }
  });

  // ✅ EXISTING: Legacy /mcp endpoint (preserve existing behavior)
  // NOTE: Wildcard route handles /mcp with empty namespace, but keeping explicit route for clarity
  this.onHTTPRequest({ path: '/mcp', method: 'POST' }, async (req, res) => {
    const server = await this.getMcpServerForNamespaces([], { includeSubnamespaces: false });
    await this.handleMcpRequest(server, req, res);
  });
}
```

**Integration Tests:** `src/apps/tool-orchestrator-service/__tests__/mcp-namespace-routing.test.ts`

```typescript
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client } from '@modelcontextprotocol/client';

describeIf(process.env.DATABASE_URL, 'MCP Namespace Routing (Integration)', () => {
  let orchestratorUrl: string;
  let agentDevContext: string;

  beforeAll(async () => {
    // Deploy tool-orchestrator to agent-dev context
    agentDevContext = 'agent-dev-sprint68-routing';
    await agent_dev.provision({ name: agentDevContext });
    await deployService('tool-orchestrator', agentDevContext);

    orchestratorUrl = 'http://tool-orchestrator:3000';
  });

  afterAll(async () => {
    await agent_dev.destroy({ name: agentDevContext, confirm: true });
  });

  it('should return platform tools via /mcp/platform', async () => {
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport({ url: `${orchestratorUrl}/mcp/platform` });

    await client.connect(transport);
    const result = await client.listTools();

    // Verify we see platform tools (~230)
    expect(result.tools.length).toBeGreaterThan(200);
    expect(result.tools.length).toBeLessThan(250);

    // Verify all tools are platform-related
    const hasPlatformTools = result.tools.every(t =>
      t.name.startsWith('bit.') ||
      t.name.startsWith('tool.') ||
      t.name.startsWith('model.') ||
      t.name.startsWith('composition.')
    );
    expect(hasPlatformTools).toBe(true);

    await client.close();
  });

  it('should return domain tools via /mcp/domain', async () => {
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport({ url: `${orchestratorUrl}/mcp/domain` });

    await client.connect(transport);
    const result = await client.listTools();

    // Verify we see domain tools (~280)
    expect(result.tools.length).toBeGreaterThan(250);

    // Verify tools are NOT all platform tools
    const hasNonPlatformTools = result.tools.some(t =>
      !t.name.startsWith('bit.') &&
      !t.name.startsWith('tool.') &&
      !t.name.startsWith('model.') &&
      !t.name.startsWith('composition.')
    );
    expect(hasNonPlatformTools).toBe(true);

    await client.close();
  });

  it('should return creative subset via /mcp/domain/creative', async () => {
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport({ url: `${orchestratorUrl}/mcp/domain/creative` });

    await client.connect(transport);
    const result = await client.listTools();

    // Verify we see creative tools (~80)
    expect(result.tools.length).toBeGreaterThan(60);
    expect(result.tools.length).toBeLessThan(100);

    await client.close();
  });

  it('should preserve legacy /mcp behavior (200-tool limit)', async () => {
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport({ url: `${orchestratorUrl}/mcp` });

    await client.connect(transport);
    const result = await client.listTools();

    // Verify 200-tool limit applied
    expect(result.tools.length).toBeLessThanOrEqual(200);

    // Verify prioritization (admin tools first)
    const firstTool = result.tools[0];
    expect(
      firstTool.name.startsWith('tool.') ||
      firstTool.name.startsWith('model.') ||
      firstTool.name.startsWith('composition.')
    ).toBe(true);

    await client.close();
  });

  it('should handle invalid namespace paths gracefully', async () => {
    const response = await fetch(`${orchestratorUrl}/mcp/INVALID/PATH`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain('Invalid namespace path');
  });

  it('should respond within 500ms for all namespace endpoints', async () => {
    const endpoints = ['/mcp/platform', '/mcp/domain', '/mcp/domain/creative', '/mcp'];

    for (const endpoint of endpoints) {
      const start = Date.now();
      const response = await fetch(`${orchestratorUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
      });
      const duration = Date.now() - start;

      expect(response.status).toBe(200);
      expect(duration).toBeLessThan(500);
    }
  });
});
```

**Manual Validation Script:** `scripts/test-namespace-routing.sh`

```bash
#!/bin/bash
# Manual validation script for namespace routing

ORCHESTRATOR_URL="${TOOL_ORCHESTRATOR_URL:-http://tool-orchestrator:3000}"

echo "=== Testing Namespace Routing ==="
echo ""

# Test 1: /mcp/platform
echo "1. Testing /mcp/platform (expect ~230 tools)"
curl -s -X POST "$ORCHESTRATOR_URL/mcp/platform" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' | \
  jq '.result.tools | length'
echo ""

# Test 2: /mcp/domain
echo "2. Testing /mcp/domain (expect ~280 tools)"
curl -s -X POST "$ORCHESTRATOR_URL/mcp/domain" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' | \
  jq '.result.tools | length'
echo ""

# Test 3: /mcp/domain/creative
echo "3. Testing /mcp/domain/creative (expect ~80 tools)"
curl -s -X POST "$ORCHESTRATOR_URL/mcp/domain/creative" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' | \
  jq '.result.tools | length'
echo ""

# Test 4: /mcp (legacy)
echo "4. Testing /mcp (legacy, expect 200 tools max)"
curl -s -X POST "$ORCHESTRATOR_URL/mcp" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' | \
  jq '.result.tools | length'
echo ""

# Test 5: Invalid namespace
echo "5. Testing invalid namespace (expect 400 error)"
curl -s -X POST "$ORCHESTRATOR_URL/mcp/INVALID/PATH" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' | \
  jq '.error.error'
echo ""

echo "=== Tests Complete ==="
```

**Acceptance Criteria:**
- ✅ Wildcard route `/mcp/*` handles all namespace paths
- ✅ Namespace path extracted correctly from URL
- ✅ Invalid namespace paths return 400 Bad Request
- ✅ Empty namespace path delegates to legacy `/mcp` behavior
- ✅ Integration tests pass (6+ tests)
- ✅ Manual validation script confirms correct tool counts
- ✅ Performance: Response time < 500ms for all endpoints

---

### Task 2.3: Implement Namespace-Filtered MCP Server Creation (4-5 hours)

**File:** `src/apps/tool-orchestrator-service.ts`

**Objective:** Create `getMcpServerForNamespaces()` method that generates MCP servers with filtered tool lists based on namespace(s).

**Implementation:**

```typescript
/**
 * Create MCP server filtered by namespace(s).
 *
 * @param namespaces - Array of namespace paths to include (empty = all tools)
 * @param options.includeSubnamespaces - If true, use prefix matching (default: true)
 * @returns MCP server with filtered tool list
 */
protected async getMcpServerForNamespaces(
  namespaces: string[],
  options: { includeSubnamespaces?: boolean } = {}
): Promise<any> {  // Returns McpServer (import from @modelcontextprotocol/server)
  const logger = this.getLogger();
  const includeSubnamespaces = options.includeSubnamespaces ?? true;

  // Query tools by namespace(s)
  let tools: ToolRegistryDocument[];

  if (namespaces.length === 0) {
    // No namespaces = all tools (legacy /mcp endpoint)
    tools = await this.toolRegistry!.queryTools({});

    // Apply MCP_MAX_TOOLS_LIST limit for legacy endpoint only
    const maxTools = parseInt(process.env.MCP_MAX_TOOLS_LIST || '200', 10);
    if (tools.length > maxTools) {
      logger.warn('mcp_server.tools_truncated', {
        total: tools.length,
        limit: maxTools,
        endpoint: 'legacy /mcp',
      });

      // Apply existing prioritization logic (admin → platform → domain)
      tools = this.prioritizeTools(tools).slice(0, maxTools);
    }

  } else if (includeSubnamespaces) {
    // Prefix matching (include sub-namespaces)
    tools = await this.toolRegistry!.queryToolsByNamespacePrefix(namespaces);

  } else {
    // Exact matching (specific namespaces only)
    tools = await this.toolRegistry!.queryToolsByNamespaces(namespaces);
  }

  logger.info('mcp_server.namespace_filter', {
    namespaces: namespaces.length > 0 ? namespaces : ['[all]'],
    toolCount: tools.length,
    includeSubnamespaces,
    maxToolsLimit: namespaces.length === 0 ? parseInt(process.env.MCP_MAX_TOOLS_LIST || '200', 10) : 'none',
  });

  // Create MCP server with filtered tools
  const { McpServer, ServerContext } = await import('@modelcontextprotocol/server');

  const serverName = namespaces.length > 0
    ? `tool-orchestrator-${namespaces.join(',')}`
    : 'tool-orchestrator';

  const server = new McpServer(
    { name: serverName, version: '1.0.0' },
    { capabilities: { tools: tools.length > 0 ? {} : undefined } }
  );

  // Register filtered tools
  for (const tool of tools) {
    server.registerTool(tool.id, {
      description: tool.description || 'No description',
      inputSchema: tool.inputSchema,
    }, async (args: any, ctx: ServerContext) => {
      return await this.executeToolById(tool.id, args, ctx);
    });
  }

  return server;
}

/**
 * Prioritize tools for legacy /mcp endpoint (preserve existing Sprint 66 logic).
 *
 * Priority order:
 * 1. Admin tools (tool.*, model.*, composition.*)
 * 2. Platform tools (bit.*)
 * 3. Domain tools (everything else)
 */
private prioritizeTools(tools: ToolRegistryDocument[]): ToolRegistryDocument[] {
  const adminTools = tools.filter(t =>
    t.canonicalName?.startsWith('tool.') ||
    t.canonicalName?.startsWith('model.') ||
    t.canonicalName?.startsWith('composition.')
  );

  const platformTools = tools.filter(t =>
    t.canonicalName === 'bit' || t.canonicalName?.startsWith('bit.')
  );

  const domainTools = tools.filter(t =>
    !adminTools.includes(t) && !platformTools.includes(t)
  );

  return [...adminTools, ...platformTools, ...domainTools];
}
```

**Unit Tests:** `src/apps/tool-orchestrator-service/__tests__/mcp-server-namespace-filter.test.ts`

```typescript
import { ToolOrchestratorServer } from '../tool-orchestrator-service';

describe('ToolOrchestratorServer - Namespace Filtering', () => {
  let orchestrator: ToolOrchestratorServer;
  let mockRegistry: any;

  beforeEach(() => {
    mockRegistry = {
      queryTools: jest.fn(),
      queryToolsByNamespaces: jest.fn(),
      queryToolsByNamespacePrefix: jest.fn(),
    };
    orchestrator = new ToolOrchestratorServer();
    (orchestrator as any).toolRegistry = mockRegistry;
  });

  describe('getMcpServerForNamespaces', () => {
    it('should query all tools when namespaces array is empty', async () => {
      mockRegistry.queryTools.mockResolvedValue([
        { id: 'tool1', canonicalName: 'bit.config.get' },
        { id: 'tool2', canonicalName: 'tool.list' },
      ]);

      await (orchestrator as any).getMcpServerForNamespaces([]);

      expect(mockRegistry.queryTools).toHaveBeenCalledWith({});
    });

    it('should use prefix matching when includeSubnamespaces is true', async () => {
      mockRegistry.queryToolsByNamespacePrefix.mockResolvedValue([
        { id: 'tool1', namespaces: ['platform'] },
        { id: 'tool2', namespaces: ['platform/admin'] },
      ]);

      await (orchestrator as any).getMcpServerForNamespaces(['platform'], {
        includeSubnamespaces: true
      });

      expect(mockRegistry.queryToolsByNamespacePrefix).toHaveBeenCalledWith(['platform']);
    });

    it('should use exact matching when includeSubnamespaces is false', async () => {
      mockRegistry.queryToolsByNamespaces.mockResolvedValue([
        { id: 'tool1', namespaces: ['platform'] },
      ]);

      await (orchestrator as any).getMcpServerForNamespaces(['platform'], {
        includeSubnamespaces: false
      });

      expect(mockRegistry.queryToolsByNamespaces).toHaveBeenCalledWith(['platform']);
    });

    it('should apply 200-tool limit to legacy endpoint only', async () => {
      const allTools = Array.from({ length: 300 }, (_, i) => ({
        id: `tool${i}`,
        canonicalName: `tool${i}`,
      }));
      mockRegistry.queryTools.mockResolvedValue(allTools);

      process.env.MCP_MAX_TOOLS_LIST = '200';
      const server = await (orchestrator as any).getMcpServerForNamespaces([]);

      // Should truncate to 200 tools
      const registeredTools = (server as any)._registeredTools || [];
      expect(registeredTools.length).toBeLessThanOrEqual(200);
    });

    it('should NOT apply tool limit to namespace endpoints', async () => {
      const allTools = Array.from({ length: 300 }, (_, i) => ({
        id: `tool${i}`,
        canonicalName: `tool${i}`,
        namespaces: ['domain'],
      }));
      mockRegistry.queryToolsByNamespacePrefix.mockResolvedValue(allTools);

      const server = await (orchestrator as any).getMcpServerForNamespaces(['domain']);

      // Should NOT truncate namespace endpoints
      const registeredTools = (server as any)._registeredTools || [];
      expect(registeredTools.length).toBe(300);
    });
  });

  describe('prioritizeTools', () => {
    it('should prioritize admin tools first', () => {
      const tools = [
        { id: 'domain1', canonicalName: 'custom.tool' },
        { id: 'admin1', canonicalName: 'tool.list' },
        { id: 'platform1', canonicalName: 'bit.config.get' },
        { id: 'admin2', canonicalName: 'model.get' },
      ];

      const prioritized = (orchestrator as any).prioritizeTools(tools);

      expect(prioritized[0].canonicalName).toBe('tool.list');
      expect(prioritized[1].canonicalName).toBe('model.get');
    });

    it('should prioritize platform tools second', () => {
      const tools = [
        { id: 'domain1', canonicalName: 'custom.tool' },
        { id: 'platform1', canonicalName: 'bit.config.get' },
      ];

      const prioritized = (orchestrator as any).prioritizeTools(tools);

      expect(prioritized[0].canonicalName).toBe('bit.config.get');
      expect(prioritized[1].canonicalName).toBe('custom.tool');
    });

    it('should prioritize domain tools last', () => {
      const tools = [
        { id: 'domain1', canonicalName: 'custom.tool' },
        { id: 'admin1', canonicalName: 'tool.list' },
        { id: 'domain2', canonicalName: 'image.generate' },
      ];

      const prioritized = (orchestrator as any).prioritizeTools(tools);

      expect(prioritized[2].canonicalName).toBe('image.generate');
    });
  });
});
```

**Acceptance Criteria:**
- ✅ `getMcpServerForNamespaces()` creates MCP server with filtered tools
- ✅ Empty namespace array returns all tools (legacy behavior)
- ✅ Prefix matching includes sub-namespaces when `includeSubnamespaces: true`
- ✅ Exact matching returns specific namespaces when `includeSubnamespaces: false`
- ✅ 200-tool limit applied ONLY to legacy `/mcp` endpoint (empty namespaces)
- ✅ Namespace endpoints have NO tool limit
- ✅ Prioritization logic preserved for legacy endpoint
- ✅ Unit tests pass (8+ tests)
- ✅ Logging includes namespace paths, tool counts, and limits

---

## Deployment & Validation

### Agent-Dev Validation

**Prerequisites:**
- Sprint 67 backfill script run on agent-dev or staging
- All 505 tools have namespaces populated
- GIN index exists on `data->'namespaces'`

**Deployment Steps:**

```bash
# 1. Provision agent-dev context
agent_dev.provision({ name: "agent-dev-sprint68-validation" })

# 2. Deploy tool-orchestrator with namespace routing
bit deploy tool-orchestrator --context agent-dev-sprint68-validation

# 3. Verify service startup
fleet.info({ bit: "tool-orchestrator", context: "agent-dev-sprint68-validation" })

# 4. Check logs for namespace filter messages
fleet.logs({ bit: "tool-orchestrator", context: "agent-dev-sprint68-validation", limit: 50 })
# Expected: "mcp_server.namespace_filter" log entries

# 5. Run manual validation script
npm run test:namespace-routing

# 6. Run integration tests
DATABASE_URL=<agent-dev-url> npm test -- mcp-namespace-routing.test.ts

# 7. Performance validation
# See performance tests below

# 8. Clean up
agent_dev.destroy({ name: "agent-dev-sprint68-validation", confirm: true })
```

### Performance Validation

**Query Performance (SQL):**

```sql
-- Test 1: Array-overlap query (exact match)
EXPLAIN ANALYZE
SELECT * FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform/admin', 'domain/creative'];
-- Target: < 50ms, Bitmap Index Scan using idx_tool_registry_data_namespaces

-- Test 2: Array-prefix-match query (hierarchical)
EXPLAIN ANALYZE
SELECT * FROM platform_tool_registry
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem
  WHERE elem = 'platform' OR elem LIKE 'platform/%'
);
-- Target: < 100ms

-- Test 3: Multiple namespace union
EXPLAIN ANALYZE
SELECT * FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform', 'domain'];
-- Target: < 50ms
```

**MCP Endpoint Performance (curl + time):**

```bash
# Test /mcp/platform
time curl -X POST http://tool-orchestrator:3000/mcp/platform \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' > /dev/null
# Target: < 500ms

# Test /mcp/domain
time curl -X POST http://tool-orchestrator:3000/mcp/domain \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' > /dev/null
# Target: < 500ms

# Test /mcp/domain/creative
time curl -X POST http://tool-orchestrator:3000/mcp/domain/creative \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' > /dev/null
# Target: < 500ms

# Test /mcp (legacy)
time curl -X POST http://tool-orchestrator:3000/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' > /dev/null
# Target: < 500ms
```

### Success Criteria Validation

**Checklist:**

- [ ] **Wildcard route functional**
  - `/mcp/*` handles all namespace paths
  - Invalid paths return 400 Bad Request

- [ ] **Tool counts correct**
  - `/mcp/platform` returns 220-240 tools
  - `/mcp/domain` returns 270-290 tools
  - `/mcp/domain/creative` returns 70-90 tools
  - `/mcp` (legacy) returns exactly 200 tools

- [ ] **Hierarchical queries work**
  - `/mcp/platform` includes tools in `platform/admin`, `platform/config`, etc.
  - Prefix matching verified via SQL EXPLAIN

- [ ] **Legacy behavior preserved**
  - `/mcp` endpoint unchanged (200-tool limit)
  - Prioritization: admin → platform → domain
  - Zero regressions in existing llm-bot connections

- [ ] **Performance targets met**
  - MCP tools/list response < 500ms for all endpoints
  - SQL queries < 50ms (array-overlap), < 100ms (prefix-match)
  - GIN index usage confirmed via EXPLAIN ANALYZE

- [ ] **Testing complete**
  - Unit tests pass (25+ tests total)
  - Integration tests pass (6+ tests)
  - Manual validation script confirms tool counts

---

## Rollback Plan

If validation fails:

```bash
# Revert code changes
git checkout HEAD -- src/apps/tool-orchestrator-service.ts
git checkout HEAD -- src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts

# Clean up test files
rm src/apps/tool-orchestrator-service/__tests__/mcp-namespace-routing.test.ts
rm src/apps/tool-orchestrator-service/__tests__/mcp-server-namespace-filter.test.ts
rm src/apps/tool-orchestrator-service/modules/registry/__tests__/namespace-queries.test.ts
rm scripts/test-namespace-routing.sh

# Restart service
brat bit deploy tool-orchestrator

# Verify legacy behavior restored
curl -X POST http://tool-orchestrator:3000/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}' | jq '.result.tools | length'
# Expected: <= 200
```

---

## Estimated Timeline

| Task | Estimated | Buffer | Total |
|------|-----------|--------|-------|
| Task 2.1: Namespace Query Methods | 2-3 hours | +1 hour | 4 hours |
| Task 2.2: Wildcard MCP Route Handler | 3-4 hours | +1 hour | 5 hours |
| Task 2.3: Namespace-Filtered MCP Server | 4-5 hours | +1 hour | 6 hours |
| Testing & Validation | 2 hours | +1 hour | 3 hours |
| Documentation | 1 hour | - | 1 hour |
| **Total** | **12-15 hours** | **+4 hours** | **19 hours** |

**Sprint 67 Comparison:**
- Sprint 67 estimated: 17 hours
- Sprint 67 actual: 12 hours (41% ahead of schedule)
- Sprint 68 estimated: 19 hours
- Sprint 68 target: 14-15 hours (applying Sprint 67 learnings)

---

## Documentation Deliverables

1. **Verification Report** (`verification-report.md`)
   - Test results summary
   - Performance validation
   - Success criteria checklist
   - SQL query performance analysis

2. **Retro Document** (`retro.md`)
   - What went well
   - What could be improved
   - Action items for Sprint 3

3. **Key Learnings** (`key-learnings.md`)
   - Technical insights
   - Pattern reusability
   - Performance optimization techniques

---

## Next Sprint Preview (Sprint 3)

**Sprint 3 Goal:** Client Integration & Configuration

**Key Tasks:**
1. Update `mcp-client-profile.ts` to parse `MCP_TOOL_NAMESPACES` env var
2. Update llm-bot configuration to use dual namespace connections
3. Create namespace configuration guide
4. Document troubleshooting patterns

**Estimated Duration:** 1 week (10-12 hours)

---

**End of Sprint Execution Plan**
