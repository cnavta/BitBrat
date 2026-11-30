# Sprint 68 Key Learnings

**Sprint**: sprint-68-e9oklk
**Date**: 2026-11-30
**Focus**: Tool Name Fixes & Tool Lifecycle Discovery

## Technical Learnings

### 1. Code Fixes Don't Retroactively Clean Data ⚠️

**Context**: Deployed clean canonical name extraction code, but llm-bot still failed

**Discovery**: New code only applies to NEW imports. Existing database had 794 corrupted tools from before the fix.

**Lesson**: When fixing data corruption:
1. Deploy code fix first (prevent new corruption)
2. Plan data migration explicitly (clean existing corruption)
3. Verify existing data state before assuming fix is complete

**Application**: Always pair code fixes with data migration strategy

---

### 2. PostgreSQL Limitations: Set-Returning Functions

**Context**: Attempted complex regex UPDATE query to extract canonical names

**Error**:
```sql
UPDATE platform_tool_registry
SET data = jsonb_set(data, '{canonicalName}', to_jsonb(
  COALESCE((regexp_matches(...)[1], ...)
));
-- ERROR: set-returning functions are not allowed in COALESCE
```

**Lesson**: PostgreSQL doesn't allow `regexp_matches()` (set-returning) in `COALESCE`

**Workaround**: Use simpler approach (DELETE corrupted rows + re-import)

**Application**: Start with simple SQL, escalate to complex only if necessary

---

### 3. Dual-Registration Creates Synchronization Complexity 🚨

**Discovery**: Tools exist in TWO places:
- **Self-registration** (bit's in-memory MCP server)
- **Centralized import** (tool-orchestrator's PostgreSQL registry)

**Problem**: No single source of truth
- Bits update tools → Registry is stale
- Import fails → Registry is incomplete
- Circular import → Data corruption

**Lesson**: Dual-registration requires explicit synchronization strategy

**Options**:
1. Event-driven sync (bits publish updates)
2. Polling with invalidation
3. Remove centralized registry (lose observability)

**Recommendation**: Sprint 69 to implement event-driven sync

---

### 4. Circular Import Vulnerability

**Discovery**: Tool-orchestrator imported tools FROM ITSELF

**Result**: Recursive namespace prefix concatenation
- 1st import: `mcp:platform/admin.bit.info`
- 2nd import: `mcp:tool-orchestrator.platform/admin.bit.info`
- 3rd import: `mcp:tool-orchestrator.tool-orchestrator.platform/admin.bit.info`

**Lesson**: Services must not import tools from themselves

**Solution**: Add guard in MCP client manager:
```typescript
const servers = getAllServers().filter(s => s.name !== this.name);
```

**Application**: Defensive programming against circular dependencies

---

### 5. Environment Variable Conventions Vary by Context

**Discovery**: Migration script expected `DATABASE_URL` in `.env`, but staging only has:
```bash
POSTGRES_USER=bitbrat
POSTGRES_PASSWORD=bitbrat_dev_password
```

**Why**: EnvironmentResolver auto-constructs `DATABASE_URL` during deployment, but standalone scripts can't access it

**Lesson**: Document environment variable conventions per context (local vs staging vs prod)

**Workaround**: Use `docker exec -i postgres psql` for direct SQL access

**Application**: Verify environment prerequisites before writing migration scripts

---

## Architectural Learnings

### 6. Tool Count "Inflation" Is Intentional Design

**Initial Assumption**: 626 tools is duplication/corruption (expected ~300-400)

**Reality**: 18 services × 11 `bit.*` control tools = ~198 intentional duplicates
- Each service has its own `bit.health`, `bit.info`, `bit.restart`, etc.
- This is NOT a bug, it's the designed Bit control plane architecture

**Lesson**: Document intended tool count ranges for validation

**Application**: Create tool count baselines to detect actual corruption

---

### 7. Namespace Complexity Indicates Architecture Issues

**Discovery**: Namespace arrays had nested structures with slashes:
```json
{
  "namespaces": ["platform/admin", "platform", "admin", "platform/monitoring", "monitoring"]
}
```

**Root Cause**: Import logic didn't sanitize/validate external data

**Lesson**: Complex nested structures in simple fields → architectural smell

**Solution**: Simplified to single-element arrays: `["persistence"]`, `["utility"]`

**Application**: Data model should match conceptual model (simple namespace = single string)

---

### 8. Tool Ownership Is Unclear

**Question**: Who owns the canonical definition of a tool?
- Bit that self-registers it?
- Tool-orchestrator that imports it?
- PostgreSQL registry?

**Current State**: All three "own" different versions

**Lesson**: Unclear ownership → synchronization bugs, data corruption

**Recommendation**: Sprint 69 to establish clear ownership model (likely: bit owns definition, orchestrator owns metrics)

---

## Process Learnings

### 9. SQL-First for Data Operations

**Context**: TypeScript migration script vs direct SQL commands

**Result**: SQL via `docker exec` was 10x faster to iterate

**Lesson**: For data cleanup/migration:
1. Use SQL first (immediate feedback, easy iteration)
2. Use TypeScript scripts only for complex logic/validation
3. Prototype in SQL, productionize in TypeScript if needed

**Application**: Don't overcomplicate data migrations

---

### 10. Emergency Fixes Still Need Minimal Tests

**Context**: Sprint 68 added ~150 lines of code, 0 automated tests

**Risk**: Regression if someone changes canonical name extraction logic

**Lesson**: Even under time pressure, add minimal test coverage:
- 1 unit test for canonical name extraction
- 1 integration test for tool registration flow
- Total effort: ~30 minutes

**Application**: "No time for tests" creates technical debt

---

### 11. Checkpoints Prevent Miscommunication

**User Actions**:
1. "Hold up. Pause and give me a summary"
2. "Are bits registering themselves AND we are running an import?"

**Result**: Clarified understanding, redirected investigation

**Lesson**: Periodic checkpoints prevent wasted effort on wrong assumptions

**Application**: When uncertain, pause and verify understanding

---

### 12. Root Cause Analysis Uncovers Bigger Issues

**Original Problem**: Tool names >128 characters

**Investigation Path**:
1. Fix: Truncation logic (symptom)
2. Deeper: Canonical name pollution (proximate cause)
3. Deeper: Dual-registration architecture (root cause)
4. Deeper: Unclear tool ownership (systemic issue)

**Lesson**: Don't stop at first fix. Ask "why" 3-5 times.

**Application**: Emergency fixes should include root cause analysis

---

## Domain-Specific Learnings (MCP/BitBrat)

### 13. MCP Tool Namespacing Best Practices

**Discovery**: Tool names should be:
- Short canonical name (e.g., `bit.health`)
- Optional namespace prefix for routing (e.g., `persistence.bit.health`)
- Never embedded in canonical name itself

**Anti-pattern**: `platform/admin.platform.admin.bit.health` (prefix pollution)

**Best Practice**: `bit.health` with separate `namespaces: ["platform/admin"]`

**Application**: Clean separation of concerns (name vs namespace)

---

### 14. Bit Control Plane Is Per-Service, Not Centralized

**Discovery**: Each of 18 services has its own `bit.*` tools

**Why**: Each bit independently administers itself
- `llm-bot/bit.health` → llm-bot's health
- `persistence/bit.health` → persistence's health

**Lesson**: Decentralized control plane = intentional duplication

**Application**: Don't try to "deduplicate" `bit.*` tools across services

---

### 15. Tool-Orchestrator Role Confusion

**Current State**: Tool-orchestrator is BOTH:
1. MCP server (exposes aggregated tools)
2. MCP client (imports tools from other bits)
3. Registry (stores tools in PostgreSQL)
4. Metrics collector (observability)

**Problem**: Too many responsibilities → complexity

**Lesson**: Single Responsibility Principle applies to services too

**Recommendation**: Sprint 69 to split responsibilities:
- Tool registry (storage + discovery)
- Tool observer (metrics + health)
- Tool gateway (MCP aggregation)

---

## Sprint 69 Implications

### Must Address
1. ✅ **Event-driven tool sync** - Replace polling import with pub/sub
2. ✅ **Circular import guard** - Prevent self-import
3. ✅ **Clear ownership model** - Bit owns definition, orchestrator owns metrics
4. ✅ **Tool lifecycle states** - active, deprecated, inactive

### Should Address
5. Database backup strategy (before major migrations)
6. Tool count validation (expected ranges)
7. Integration tests for registration flow
8. DATABASE_URL in staging .env

### Could Address
9. Performance benchmarks (query times, import duration)
10. Tool catalog UI for discovery
11. Tool versioning support

---

## Quotes Worth Remembering

> "If bits are registering themselves, why do we need to run an import?"

**Answer**: Centralized observability, metrics, discovery. But dual-registration creates synchronization complexity that must be managed.

---

> "Are bits registering themselves AND we are running an import?"

**Answer**: Yes. And that's the root cause of our synchronization issues.

---

## Closing Thoughts

Sprint 68 achieved its primary objective (fix tool name length violations) but uncovered **architectural complexity** that requires dedicated focus. The key insight: **dual-registration without explicit synchronization creates drift and corruption**.

**Next sprint must answer**:
- Who owns the canonical tool definition?
- How do bits notify orchestrator of changes?
- Can we maintain observability without centralized import?
- How do we prevent circular imports?

**Key Takeaway**: Emergency fixes are opportunities for architectural discovery. Don't just fix symptoms—investigate root causes and document findings for future sprints.
