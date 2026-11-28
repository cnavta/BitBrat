# Sprint 67 Staging Deployment Guide

**Sprint ID:** sprint-67-af44x5
**Component:** Tool Namespacing Foundation
**Status:** Ready for Staging Deployment

---

## Prerequisites

✅ Code deployed to staging environment
⏳ Staging DATABASE_URL available
⏳ Access to staging PostgreSQL database
⏳ Node.js environment with npm installed

---

## Deployment Steps

### Step 1: Create GIN Index (5 minutes)

**Connect to staging PostgreSQL:**

```bash
# Using psql
psql $DATABASE_URL

# Or using connection string directly
psql postgresql://user:password@staging-db-host:5432/bitbrat_staging
```

**Run migration SQL:**

```sql
-- Create GIN index for JSONB array queries
CREATE INDEX IF NOT EXISTS idx_tool_registry_data_namespaces
ON platform_tool_registry USING GIN ((data->'namespaces'));

-- Verify index was created
\di idx_tool_registry_data_namespaces
```

**Expected Output:**
```
CREATE INDEX
```

**Verify index:**
```sql
SELECT indexname, indexdef
FROM pg_indexes
WHERE indexname = 'idx_tool_registry_data_namespaces';
```

**Expected Output:**
```
indexname                            | indexdef
-------------------------------------|----------
idx_tool_registry_data_namespaces   | CREATE INDEX idx_tool_registry_data_namespaces ON public.platform_tool_registry USING gin ((data -> 'namespaces'::text))
```

✅ **Step 1 Complete** - GIN index created

---

### Step 2: Pre-Backfill Validation (2 minutes)

**Check current state:**

```sql
-- How many tools exist?
SELECT COUNT(*) as total_tools FROM platform_tool_registry;

-- How many already have namespaces?
SELECT
  COUNT(*) FILTER (WHERE data->'namespaces' IS NOT NULL AND jsonb_array_length(data->'namespaces') > 0) as with_namespaces,
  COUNT(*) FILTER (WHERE data->'namespaces' IS NULL OR jsonb_array_length(data->'namespaces') = 0) as without_namespaces,
  COUNT(*) as total
FROM platform_tool_registry;
```

**Expected Output (before backfill):**
```
total_tools
-----------
505

with_namespaces | without_namespaces | total
----------------|--------------------|---------
0               | 505                | 505
```

If `with_namespaces > 0`, some tools already have namespaces (safe to proceed, script is idempotent).

✅ **Step 2 Complete** - Pre-backfill state verified

---

### Step 3: Run Backfill Script (Dry-Run) (5 minutes)

**Purpose:** Preview changes without modifying database.

**Command:**

```bash
# SSH to staging server
ssh staging-server

# Navigate to application directory
cd /path/to/bitbrat

# Set DATABASE_URL (if not already in environment)
export DATABASE_URL="postgresql://user:password@staging-db-host:5432/bitbrat_staging"

# Run dry-run
npm run backfill-namespaces -- --dry-run
```

**Expected Output:**

```
=== Tool Namespaces Backfill ===

Configuration:
  Dry Run: YES (no database changes)

Step 1: Initializing DocumentStore...
✓ DocumentStore initialized

Step 2: Fetching all tools from registry...
✓ Found 505 tools

Step 3: Identifying tools needing namespace assignment...
✓ 505 tools need namespace assignment

Step 4: Assigning namespaces...
✓ Namespace assignment complete

=== DRY RUN - Preview of Changes ===

Namespace distribution:
  platform/admin: 150 tools
  platform: 150 tools
  admin: 150 tools
  domain: 100 tools
  platform/tools: 50 tools
  platform/config: 25 tools
  ... (etc.)

Sample tools (first 10):
  - bit.config.get
    Namespaces: platform/admin, platform, admin, platform/config, configuration
  - bit.flags.set
    Namespaces: platform/admin, platform, admin, platform/flags, feature-flags
  ... (etc.)

Total tools to update: 505
Total unique namespaces: 25

Run without --dry-run to apply changes.
```

**Review the output:**
- ✅ **Total tools matches expected count** (505)
- ✅ **Namespace distribution looks reasonable**
- ✅ **Sample tool namespaces are correct** (bit.config.get → platform/config)
- ⚠️ **Check uncategorized count** (should be 0, or < 5 acceptable)

If uncategorized count > 5, review those tools before proceeding.

✅ **Step 3 Complete** - Dry-run validated

---

### Step 4: Execute Actual Backfill (10 minutes)

**WARNING:** This will modify the database. Ensure dry-run output looks correct before proceeding.

**Command:**

```bash
# Run backfill (WITHOUT --dry-run flag)
npm run backfill-namespaces
```

**Expected Output:**

```
=== Tool Namespaces Backfill ===

Configuration:
  Dry Run: NO

Step 1: Initializing DocumentStore...
✓ DocumentStore initialized

Step 2: Fetching all tools from registry...
✓ Found 505 tools

Step 3: Identifying tools needing namespace assignment...
✓ 505 tools need namespace assignment

Step 4: Assigning namespaces...
✓ Namespace assignment complete

Step 5: Updating tools in database...
  Progress: 50/505 tools updated
  Progress: 100/505 tools updated
  Progress: 150/505 tools updated
  Progress: 200/505 tools updated
  Progress: 250/505 tools updated
  Progress: 300/505 tools updated
  Progress: 350/505 tools updated
  Progress: 400/505 tools updated
  Progress: 450/505 tools updated
  Progress: 500/505 tools updated
✓ Updated 505 tools

Step 6: Rebuilding namespace metadata...
✓ Namespace metadata rebuild complete

=== Backfill Summary ===
Total tools in registry: 505
Tools updated: 505
Unique namespaces created: 25

Top 10 namespaces by tool count:
  platform/admin: 150 tools
  platform: 150 tools
  admin: 150 tools
  domain: 100 tools
  platform/tools: 50 tools
  platform/config: 25 tools
  ... (etc.)

✅ Backfill completed successfully!
```

**If backfill fails mid-execution:**

The script is idempotent - safe to run multiple times. Simply run the command again:

```bash
npm run backfill-namespaces
```

Already-processed tools will be skipped.

✅ **Step 4 Complete** - Backfill executed successfully

---

### Step 5: Post-Backfill Validation (10 minutes)

**Connect to PostgreSQL:**

```bash
psql $DATABASE_URL
```

**Run validation queries:**

```sql
-- Validation 1: Verify all tools have namespaces (target: 0)
SELECT COUNT(*) as tools_without_namespaces
FROM platform_tool_registry
WHERE data->'namespaces' IS NULL
   OR jsonb_array_length(data->'namespaces') = 0;
```

**Expected:** `0`

```sql
-- Validation 2: Check for uncategorized tools (target: 0, acceptable: < 5)
SELECT COUNT(*) as uncategorized_tools
FROM platform_tool_registry
WHERE data->'namespaces' @> '["uncategorized"]'::jsonb;
```

**Expected:** `0` (or `< 5` with manual review)

```sql
-- Validation 3: Verify namespace distribution (top 10)
SELECT
  jsonb_array_elements_text(data->'namespaces') as namespace,
  COUNT(*) as tool_count
FROM platform_tool_registry
GROUP BY namespace
ORDER BY tool_count DESC
LIMIT 10;
```

**Expected Output (sample):**
```
namespace       | tool_count
----------------|------------
platform/admin  | 150
platform        | 150
admin           | 150
domain          | 100
platform/tools  | 50
... (etc.)
```

```sql
-- Validation 4: Verify namespace metadata table populated
SELECT COUNT(*) as namespace_count FROM platform_tool_namespaces;
```

**Expected:** `25-50` unique namespaces

```sql
-- Validation 5: Check namespace metadata (top 10 by tool count)
SELECT
  data->>'path' as namespace_path,
  data->>'displayName' as display_name,
  (data->>'toolCount')::int as tool_count
FROM platform_tool_namespaces
ORDER BY (data->>'toolCount')::int DESC
LIMIT 10;
```

**Expected Output (sample):**
```
namespace_path  | display_name    | tool_count
----------------|-----------------|------------
platform/admin  | Platform Admin  | 150
platform        | Platform        | 150
domain          | Domain          | 100
... (etc.)
```

✅ **Step 5 Complete** - Data completeness validated

---

### Step 6: Performance Validation (5 minutes)

**Update statistics for query planner:**

```sql
ANALYZE platform_tool_registry;
```

**Test array-overlap query performance:**

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform/admin', 'domain/creative'];
```

**Expected Output (key parts):**

```
Bitmap Index Scan on idx_tool_registry_data_namespaces
  ...
Planning Time: 0.5 ms
Execution Time: 15 ms  <-- Should be < 50ms
```

**✅ Success Criteria:**
- Shows "Bitmap Index Scan" (not "Seq Scan")
- Execution Time < 50ms

**❌ If you see "Seq Scan" instead:**

```sql
-- Verify index exists
\di idx_tool_registry_data_namespaces

-- Re-run ANALYZE
ANALYZE platform_tool_registry;

-- Check PostgreSQL version (requires 9.4+)
SELECT version();
```

**Test array-prefix-match query performance:**

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM platform_tool_registry
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem
  WHERE elem = 'platform' OR elem LIKE 'platform/%'
);
```

**Expected Output:**
```
Execution Time: 80 ms  <-- Should be < 100ms
```

**Check index size:**

```sql
SELECT
  pg_size_pretty(pg_relation_size('idx_tool_registry_data_namespaces')) as index_size,
  pg_size_pretty(pg_relation_size('platform_tool_registry')) as table_size;
```

**Expected:**
```
index_size | table_size
-----------|------------
200 KB     | 2 MB
```

✅ **Step 6 Complete** - Performance targets met

---

### Step 7: Integration Test Validation (5 minutes)

**Run integration tests against staging database:**

```bash
# Set DATABASE_URL to staging
export DATABASE_URL="postgresql://user:password@staging-db-host:5432/bitbrat_staging"

# Run array operator tests
npm test -- array-operators.test.ts

# Run tool registration tests
npm test -- tool-registration-with-namespaces.test.ts

# Run namespace assignment tests
npm test -- namespace-assignment.test.ts
```

**Expected Output:**

```
Test Suites: 3 passed, 3 total
Tests:       46 passed, 46 total
  - array-operators.test.ts: 15 passed
  - tool-registration-with-namespaces.test.ts: 8 passed
  - namespace-assignment.test.ts: 23 passed
```

✅ **Step 7 Complete** - Integration tests passing

---

## Success Checklist

Before marking deployment complete, verify all criteria:

- [ ] GIN index created and verified (`\di idx_tool_registry_data_namespaces`)
- [ ] All 505 tools have namespaces (0 without namespaces)
- [ ] Zero tools in 'uncategorized' namespace (or < 5 with review)
- [ ] Namespace metadata table populated (25-50 entries)
- [ ] Array overlap queries execute < 50ms
- [ ] Array prefix queries execute < 100ms
- [ ] EXPLAIN ANALYZE shows "Bitmap Index Scan" (not "Seq Scan")
- [ ] Statistics updated via `ANALYZE platform_tool_registry`
- [ ] Integration tests pass with DATABASE_URL set
- [ ] No errors in backfill script output

---

## Rollback Procedure (If Needed)

**WARNING:** This will remove all namespace data. Only use if backfill needs to be re-run from scratch.

```sql
-- Remove namespaces from all tools
UPDATE platform_tool_registry
SET data = data - 'namespaces';

-- Drop namespace metadata table
DROP TABLE IF EXISTS platform_tool_namespaces;

-- Drop GIN index
DROP INDEX IF EXISTS idx_tool_registry_data_namespaces;
```

After rollback, re-run deployment from Step 1.

---

## Troubleshooting

### Issue: "Index does not exist"

**Symptom:** `\di idx_tool_registry_data_namespaces` returns no rows.

**Solution:**
```sql
-- Re-run index creation
CREATE INDEX IF NOT EXISTS idx_tool_registry_data_namespaces
ON platform_tool_registry USING GIN ((data->'namespaces'));
```

---

### Issue: "Sequential Scan" instead of "Bitmap Index Scan"

**Symptom:** EXPLAIN ANALYZE shows "Seq Scan" instead of "Bitmap Index Scan".

**Solutions:**

1. Verify index exists:
   ```sql
   \di idx_tool_registry_data_namespaces
   ```

2. Update statistics:
   ```sql
   ANALYZE platform_tool_registry;
   ```

3. Verify PostgreSQL version (requires 9.4+):
   ```sql
   SELECT version();
   ```

---

### Issue: Backfill script timeout

**Symptom:** Script hangs or times out during "Step 5: Updating tools in database".

**Solutions:**

1. Check database connection:
   ```bash
   psql $DATABASE_URL -c "SELECT 1;"
   ```

2. Check progress logs - script shows progress every 50 tools
3. Script is idempotent - safe to Ctrl+C and re-run
4. Already-processed tools will be skipped

---

### Issue: High uncategorized tool count

**Symptom:** `SELECT COUNT(*) WHERE data->'namespaces' @> '["uncategorized"]'` returns > 5 tools.

**Solutions:**

1. Query tools in uncategorized namespace:
   ```sql
   SELECT
     data->>'id' as tool_id,
     data->>'canonicalName' as canonical_name,
     data->>'description' as description
   FROM platform_tool_registry
   WHERE data->'namespaces' @> '["uncategorized"]'::jsonb;
   ```

2. Review tools and identify patterns
3. Add semantic rules to assignNamespaces() method if needed
4. Re-run backfill script (idempotent)

---

## Post-Deployment Tasks

After successful staging deployment:

1. **Monitor query performance** (first 24 hours):
   - Check slow query logs for namespace queries
   - Verify index is being used consistently

2. **Review uncategorized tools** (if any):
   - Create ticket to add semantic rules for missing categories

3. **Plan production deployment**:
   - Same steps as staging
   - Schedule maintenance window (10-15 minutes)

4. **Update Sprint 67 verification report**:
   - Add actual performance metrics from staging
   - Document any issues encountered

---

## Next Steps

After successful staging deployment:

1. ✅ Mark Sprint 67 as deployed to staging
2. ⏳ Monitor staging for 24-48 hours
3. ⏳ Create PR for production deployment
4. ⏳ Schedule production deployment window

---

**Deployment Guide Version:** 1.0
**Last Updated:** 2026-11-28
**Sprint ID:** sprint-67-af44x5
