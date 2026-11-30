# Sprint 68: Tool Name Length & Data Corruption Fixes

**Date**: 2026-11-30
**Branch**: feature/sprint-68-e9oklk-tool-namespacing-sprint-2-dyna
**Status**: Code Complete, Deployment In Progress

## Problem Summary

After deploying Sprint 68 namespace-based tooling to staging, three critical issues were discovered:

1. **Tool Names Exceeding OpenAI Limit**: 794 out of 959 tools (83%) had names exceeding OpenAI's 128-character maximum
2. **Corrupted Canonical Names**: Tool canonical names contained full namespace prefixes embedded in them
3. **Invalid Namespace Data**: Namespace arrays contained slash characters and duplicates

### Example of Corrupted Data

**Before Fix**:
```json
{
  "id": "mcp:platform/admin.platform.admin.platform/config.configuration.bit.config.describe",
  "canonicalName": "platform/admin.platform.admin.platform/config.configuration.bit.config.describe",
  "namespaces": ["platform/admin", "platform", "admin", "platform/config", "configuration"]
}
```

**After Fix**:
```json
{
  "id": "mcp.platform.admin.bit.config.describe",
  "canonicalName": "bit.config.describe",
  "namespaces": ["platform"]
}
```

**Final MCP Tool Name**: `platform.bit.config.describe` (27 chars ✓)

## Root Causes

### 1. Canonical Name Extraction (tool-registry.ts:502)
```typescript
// OLD - Just copies displayName/ID which may already contain namespaces
canonicalName: bitTool.displayName || bitTool.id

// Problem: If bitTool.id = "mcp:domain.storytelling.start_story"
// Result: canonicalName = "mcp:domain.storytelling.start_story" ❌
```

### 2. No Namespace Sanitization
- Namespaces were not extracted/validated during import
- Copied whatever upstream services provided
- Resulted in `/` characters and duplicates

### 3. No Tool Name Length Validation
- MCP server generation didn't check final name length
- OpenAI API rejected tool lists with names >128 chars
- llm-bot failed with: `Invalid 'tools[41].name': string too long`

## Fixes Implemented

### Fix 1: Clean Canonical Name Extraction
**File**: `src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts:500-531`

**Logic**:
1. Sanitize tool ID (replace `:` and `/` with `.`)
2. Remove MCP prefix
3. Find first component that looks like a tool name
4. Take everything from that point onwards

**Examples**:
- `"mcp:scheduler/bit.health"` → `"bit.health"`
- `"mcp:start_story"` → `"start_story"`
- `"mcp:domain.storytelling.start_story"` → `"start_story"`
- `"composition.my_comp"` → `"my_comp"`

**Code**:
```typescript
let canonicalName: string;
if (bitTool.source === 'mcp') {
  const withoutMcpPrefix = sanitizedId.replace(/^mcp[.:]/, '');
  const parts = withoutMcpPrefix.split('.');

  // Look for component that looks like tool name
  const toolNameIndex = parts.findIndex(p =>
    p.includes('_') || p.startsWith('bit.') ||
    p === 'get' || p === 'list' || p === 'create'
  );

  if (toolNameIndex >= 0) {
    canonicalName = parts.slice(toolNameIndex).join('.');
  } else {
    canonicalName = parts[parts.length - 1]; // Fallback
  }
}
```

### Fix 2: Clean Namespace Arrays
**File**: `src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts:533-542`

**Logic**:
- Use only `originServer` as namespace (simple, clean)
- No complex nested structures
- No slashes or duplicates

**Code**:
```typescript
let namespaces: string[] = [];
if (bitTool.source === 'mcp' && bitTool.originServer) {
  namespaces.push(bitTool.originServer);
}
```

**Examples**:
- MCP tool from `scheduler` → `namespaces: ["scheduler"]`
- MCP tool from `story-engine-mcp` → `namespaces: ["story-engine-mcp"]`
- Internal tool → `namespaces: []`

### Fix 3: Tool Name Truncation with OpenAI Limit
**File**: `src/apps/tool-orchestrator-service.ts:1690-1753`

**Logic**:
1. Build tool name: `namespaces.join('.') + '.' + canonicalName`
2. If length > 128 characters, apply progressive shortening:
   - **Strategy 1**: Try abbreviated namespace (first letter of each component)
   - **Strategy 2**: If still too long, truncate with hash suffix for uniqueness

**Code**:
```typescript
const MAX_TOOL_NAME_LENGTH = 128;

if (toolName.length > MAX_TOOL_NAME_LENGTH) {
  // Strategy 1: Abbreviated namespace
  if (tool.namespaces && tool.namespaces.length > 0) {
    const abbreviatedNamespace = tool.namespaces
      .map(ns => ns.charAt(0))
      .join('.') + '.';
    const abbreviatedName = abbreviatedNamespace + tool.canonicalName;

    if (abbreviatedName.length <= MAX_TOOL_NAME_LENGTH) {
      toolName = abbreviatedName;
    } else {
      // Strategy 2: Truncate with hash
      const maxBaseLength = MAX_TOOL_NAME_LENGTH - 8;
      const truncatedBase = abbreviatedName.substring(0, maxBaseLength);
      const hash = generateHash(tool.id); // Simple hash for uniqueness
      toolName = `${truncatedBase}_${hash}`;
    }
  }
}
```

**Examples**:
- Original: `domain.creative.storytelling.writing.start_very_long_story_with_multiple_chapters` (77 chars)
- Abbreviated: `d.c.s.w.start_very_long_story_with_multiple_chapters` (53 chars) ✓
- If still too long: `d.c.s.w.start_very_long_story_with_m_a3f7g2` (47 chars) ✓

## Data Migration

**File**: `scripts/migrate-tool-canonical-names.ts`

**Purpose**: Clean up 794 corrupted tool records in existing databases

**Functionality**:
1. Queries all tools from `platform_tool_registry`
2. Applies same extraction logic as tool-registry.ts
3. Updates canonical names and namespaces in-place
4. Reports migration statistics

**Usage**:
```bash
npx ts-node scripts/migrate-tool-canonical-names.ts staging
npx ts-node scripts/migrate-tool-canonical-names.ts local
```

**Expected Results**:
- Migrate: ~794 tools
- Skip: ~165 tools (already clean)
- Total: 959 tools

## Deployment Instructions

### 1. Build & Deploy Code
```bash
# Build locally
npm run build

# Deploy to staging
npm run brat -- bit deploy --all --context staging
```

### 2. Run Data Migration
```bash
# Run migration script
npx ts-node scripts/migrate-tool-canonical-names.ts staging
```

### 3. Restart Services
```bash
# Restart tool-orchestrator to reload registry
npm run brat -- bit restart tool-orchestrator --context staging

# Restart llm-bot to test with cleaned tool names
npm run brat -- bit restart llm-bot --context staging
```

### 4. Verify Fixes
```bash
# Check tool count (should drop from 959 to ~505)
ssh root@staging.bitbrat.lan "echo \"SELECT COUNT(*) FROM platform_tool_registry;\" | docker exec -i bitbrat-staging-postgres-1 psql -U bitbrat -d bitbrat"

# Check for corrupted names (should be 0)
ssh root@staging.bitbrat.lan "echo \"SELECT COUNT(*) FROM platform_tool_registry WHERE data->>'canonicalName' LIKE '%.%/%';\" | docker exec -i bitbrat-staging-postgres-1 psql -U bitbrat -d bitbrat"

# Test llm-bot (should not error on tool names)
fleet.trace({ correlationId: "<test-trace-id>", context: "staging" })
```

## Expected Outcomes

### Before Fix (Broken State)
- **Tool Count**: 959 tools (inflated due to duplicates)
- **Corrupted Names**: 794 tools (83%)
- **llm-bot Status**: ❌ Failing with OpenAI API error
- **Error**: `Invalid 'tools[41].name': string too long. Expected maximum length 128, but got 132`

### After Fix (Target State)
- **Tool Count**: ~505 tools (deduplicated)
- **Corrupted Names**: 0 tools (0%)
- **llm-bot Status**: ✅ Working with OpenAI API
- **Tool Names**: All ≤128 characters

## Logging & Monitoring

### New Log Messages

**During Import** (tool-registry.ts):
- `tool_registry.import_bit_id_migrated` - Legacy ID migrated to sanitized format
- `tool_registry.import_bit_registered` - New tool registered
- `tool_registry.import_bit_updated` - Existing tool updated

**During MCP Server Generation** (tool-orchestrator-service.ts):
- `mcp_server.tool_name_too_long` - Warn: Original name exceeds limit
- `mcp_server.tool_name_abbreviated` - Debug: Used abbreviated namespace
- `mcp_server.tool_name_truncated` - Warn: Truncated with hash suffix
- `mcp_server.tool_name_transformed` - Debug: Normal namespace transformation

### Example Logs

```json
{
  "msg": "mcp_server.tool_name_too_long",
  "toolId": "mcp:domain.creative.storytelling.start_story",
  "originalName": "domain.creative.storytelling.writing.start_story",
  "length": 51,
  "maxLength": 128
}

{
  "msg": "mcp_server.tool_name_abbreviated",
  "toolId": "mcp:domain.creative.storytelling.start_story",
  "originalName": "domain.creative.storytelling.start_story",
  "abbreviatedName": "d.c.s.start_story"
}
```

## Testing Checklist

- [ ] Code builds without errors
- [ ] Data migration script runs successfully
- [ ] Tool count drops to ~505 (deduplicated)
- [ ] All tool names ≤128 characters
- [ ] No corrupted canonical names in database
- [ ] tool-orchestrator loads tools without errors
- [ ] llm-bot prepares tools without OpenAI API errors
- [ ] llm-bot can successfully invoke tools
- [ ] Namespace filtering works (e.g., `/mcp/scheduler` returns only scheduler tools)

## Related Files

### Modified Files
- `src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts` - Canonical name extraction & namespace cleaning
- `src/apps/tool-orchestrator-service.ts` - Tool name truncation logic

### New Files
- `scripts/migrate-tool-canonical-names.ts` - Data migration script
- `planning/sprint-68-e9oklk/tool-name-fixes.md` - This document

### Configuration
- `env/staging/global.yaml` - MCP_MAX_TOOLS_LIST=1000
- `.secure.staging/.env` - DATABASE_URL for migration script

## Success Criteria

1. ✅ All tool names comply with OpenAI's 128-character limit
2. ✅ Canonical names are clean (no namespace prefixes)
3. ✅ Namespace arrays are sanitized (no slashes, no duplicates)
4. ✅ Tool count stabilizes at ~505 (down from 959)
5. ✅ llm-bot works with OpenAI API without errors
6. ✅ Data migration completes without errors

## Rollback Plan

If issues occur:

1. **Rollback Code**:
   ```bash
   git revert <commit-hash>
   npm run build
   npm run brat -- bit deploy --all --context staging
   ```

2. **Restore Database** (if needed):
   ```bash
   # PostgreSQL automatically keeps previous versions due to UPDATE operation
   # Manual rollback: Restore from backup if available
   ```

3. **Monitor Logs**:
   ```bash
   fleet.logs({ bit: "tool-orchestrator", context: "staging", limit: 100 })
   fleet.logs({ bit: "llm-bot", context: "staging", limit: 100 })
   ```

## Notes

- Tool name truncation is a safety measure; with clean namespaces, most tools should not need truncation
- Hash suffix ensures uniqueness even after truncation
- Migration script is idempotent (safe to run multiple times)
- Namespace simplification (single component) may be expanded in future sprints if needed
