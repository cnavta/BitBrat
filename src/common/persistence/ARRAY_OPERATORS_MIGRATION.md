# Array Operators Migration Guide

**Sprint 67: Tool Namespacing Foundation**

## Overview

This guide documents the PostgreSQL GIN index requirement for optimal performance of the new `array-overlap` and `array-prefix-match` operators.

## New Operators

### array-overlap
- **Purpose**: Check if JSONB array overlaps with query array
- **PostgreSQL Implementation**: Uses `?|` operator
- **Use Case**: Find tools in ANY of specified namespaces
- **Example**: `WHERE data->'namespaces' ?| ARRAY['platform/admin', 'domain']`

### array-prefix-match
- **Purpose**: Check if any array element starts with prefix
- **PostgreSQL Implementation**: EXISTS subquery with LIKE
- **Use Case**: Find tools in namespace hierarchy
- **Example**: `WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem WHERE elem = 'platform' OR elem LIKE 'platform/%')`

## Performance Optimization

### GIN Index Creation (REQUIRED)

For optimal query performance on the `platform_tool_registry` collection, create a GIN index on the `namespaces` field:

```sql
-- Create GIN index on JSONB namespaces array
CREATE INDEX IF NOT EXISTS idx_tool_registry_data_namespaces
ON platform_tool_registry USING GIN ((data->'namespaces'));
```

**When to Create**:
- **Local development**: Run manually after first deployment
- **Staging/Production**: Include in deployment migration scripts

**Verification**:
```sql
-- Verify index exists
\di idx_tool_registry_data_namespaces

-- Verify index is used by queries (should show "Bitmap Index Scan")
EXPLAIN ANALYZE
SELECT * FROM platform_tool_registry
WHERE data->'namespaces' ?| ARRAY['platform/admin', 'domain'];
```

### Performance Targets

With GIN index:
- **array-overlap queries**: < 50ms execution time (505 tools)
- **array-prefix-match queries**: < 100ms execution time (505 tools)

Without GIN index:
- Queries will use Sequential Scan (10-100x slower)
- Not acceptable for production use

## Index Maintenance

### Statistics Update

After bulk operations (like namespace backfill), update PostgreSQL statistics:

```sql
ANALYZE platform_tool_registry;
```

This ensures the query planner has accurate information for index usage decisions.

### Index Size Monitoring

GIN indexes can be larger than the data itself. Monitor index size:

```sql
SELECT
  pg_size_pretty(pg_relation_size('idx_tool_registry_data_namespaces')) as index_size,
  pg_size_pretty(pg_relation_size('platform_tool_registry')) as table_size;
```

**Expected Index Size**: ~100-500KB for 505 tools with 1-3 namespaces each.

## Testing Integration Tests

The array operator tests are **integration tests** requiring a PostgreSQL database connection.

### Running Tests Locally

```bash
# Set DATABASE_URL environment variable
export DATABASE_URL="postgresql://user:password@localhost:5432/bitbrat_dev"

# Run array operator tests
npm test -- array-operators.test.ts
```

### CI/CD Integration

Tests will automatically skip if `DATABASE_URL` is not set:
```
Test Suites: 1 skipped, 0 of 1 total
Tests:       15 skipped, 15 total
```

To run in CI, ensure DATABASE_URL is configured in the test environment.

## Troubleshooting

### Sequential Scan Instead of Index Scan

If `EXPLAIN ANALYZE` shows "Seq Scan" instead of "Bitmap Index Scan":

1. **Verify index exists**:
   ```sql
   \di idx_tool_registry_data_namespaces
   ```

2. **Update statistics**:
   ```sql
   ANALYZE platform_tool_registry;
   ```

3. **Check query rewrite**:
   - Ensure using GIN-compatible operators (`?|` for overlap)
   - Avoid negations (NOT operators prevent index usage)

4. **Verify PostgreSQL version**:
   - Requires PostgreSQL 9.4+ for JSONB GIN indexes
   ```sql
   SELECT version();
   ```

### Slow Query Performance

If queries exceed performance targets:

1. **Check index usage** via EXPLAIN ANALYZE
2. **Verify data volume** - targets assume ~505 tools with 1-3 namespaces each
3. **Consider vacuuming** if table has high update churn:
   ```sql
   VACUUM ANALYZE platform_tool_registry;
   ```

## Migration Checklist

- [ ] GIN index created on `data->'namespaces'`
- [ ] Index verified via `\di` command
- [ ] EXPLAIN ANALYZE shows "Bitmap Index Scan"
- [ ] Array overlap queries execute < 50ms
- [ ] Array prefix queries execute < 100ms
- [ ] Statistics updated via `ANALYZE`
- [ ] Integration tests pass with DATABASE_URL set

## Related Documentation

- **Sprint 67 Execution Plan**: `planning/sprint-67-af44x5/execution-plan.md`
- **DocumentStore Interface**: `src/common/persistence/interfaces.ts`
- **PostgresDocumentStore Implementation**: `src/common/persistence/postgres-store.ts`
- **Integration Tests**: `src/common/persistence/__tests__/array-operators.test.ts`
