# BL-028 — Namespace normalisation at every writer, and migration 036

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done (the migration is written and proven on a throwaway database; it has **not** been run on staging, see "Not done here")

## What was added
- `src/common/mcp/namespace-endpoints.ts`: `toNamespaceSegment(raw)` (trim, lower-case, each run of characters outside `a-z0-9-` becomes one `-`, strip leading and trailing `-`, `null` when empty), `normalizeNamespacePath(raw)` (split on `/`, normalise each segment, drop empty ones, join, `null` when nothing is left) and `normalizeNamespaceList(list)` (normalise each, drop unusable, de-duplicate, first-seen order). Non-ASCII letters are not transliterated (they become `-`). A shared case table `src/common/mcp/__tests__/fixtures/namespace-normalization-cases.json` (20 segment cases, 14 path cases) is read by the Jest test and by the SQL check, so TypeScript and SQL stay equal.
- `ToolRegistry` (`modules/registry/tool-registry.ts`): `registerTool` normalises after auto-assignment, then validates with `NAMESPACE_PATTERN` (the looser `^[a-z0-9\-\/]+$` check and its three messages are gone; one message remains); a non-empty list with nothing usable is refused (`no usable namespace`), as an invalid namespace was before; `updateTool` does the same for an update that carries namespaces (an empty list is accepted); `importFromBit` normalises the origin server's name; a change is logged at warn (`tool_registry.namespaces_normalized`, with before and after).
- `scripts/migrate-tool-canonical-names.ts`: `extractNamespaces` now normalises the server name (it wrote the name unchanged).
- `migrations/036-normalize-tool-namespaces.sql` (see below) and `evidence/bl-028-migration-check.sh` (the throwaway-database check; output in `evidence/bl-028-migration-check.out.txt`).
- Documentation: `documentation/guides/tool-orchestrator.md` ("Namespace validity (Sprint 75)" bullet: rule, migration, dry run, backups, UNUSABLE, 60-second cache refresh).

## `importFromBit` was kept (BL-002 was wrong about its callers)
BL-002 found "no production caller" with `grep … src tools`. `scripts/import-tools-from-gateway.ts:204` calls it. The acceptance said "removed … if BL-002 confirmed no production caller; otherwise it normalises", so it stays and normalises. BL-002's evidence carries a dated correction.

## Every code path that writes `namespaces`, and the test that covers it
| # | Writer | What it writes | Now | Test |
|---|---|---|---|---|
| 1 | `ToolRegistry.registerTool` (discovery through `createToolRegistryAdapter` in `tool-orchestrator-service.ts` passes none, so they are auto-assigned; tests and other callers may pass a list) | the given list, or the auto-assigned one | normalised, validated against `NAMESPACE_PATTERN`; nothing usable is refused | `tool-registry-namespaces.test.ts` › registerTool (`Tavily Web Search`; 5 spellings that were refused before; de-duplication and order; valid lists unchanged, no warning; warning content; 4 unusable lists refused and nothing stored; metadata row for the normalised path; 13 kinds of auto-assigned tools all valid). The DB-backed `tool-registration-with-namespaces.test.ts` (4 spellings and one refusal) passed 9 of 9 against the throwaway PostgreSQL, and is skipped without `DATABASE_URL` as before |
| 2 | `ToolRegistry.assignNamespaces` (private auto-assignment) | fixed literals | all literals match the pattern, and the result goes through #1 | source-scan test: every literal in `namespaces.push(...)` of `tool-registry.ts` matches `NAMESPACE_PATTERN` (more than 20 found) |
| 3 | `ToolRegistry.updateTool` | whatever `updates.namespaces` carries; no production caller passes it | normalised, validated; empty list accepted; nothing usable refused and the row left alone; an update without namespaces does not touch them | `tool-registry-namespaces.test.ts` › updateTool (4 tests) |
| 4 | `ToolRegistry.importFromBit` (caller: `scripts/import-tools-from-gateway.ts`) | the origin server's name | `normalizeNamespacePath`; none when nothing is usable or the tool is not an MCP tool; an existing row's namespaces are not rewritten by it | `tool-registry-namespaces.test.ts` › importFromBit (3 tests) |
| 5 | `ToolRegistry.importFromMcp`, `registerComposition` | no `namespaces` field | unchanged | not writers |
| 6 | `buildExternalToolRow` / `registerDiscoveredExternalTool` (imported external servers) | the constant `['external']` (`EXTERNAL_TOOL_NAMESPACE`) | unchanged | `external-tool-rows.test.ts` (`namespaces: ['external']`); `tool-registry-namespaces.test.ts` checks the constant matches the pattern |
| 7 | `InMemoryToolRegistry` (tests) | stores what it is given; has no namespace logic | unchanged | not a production writer |
| 8 | `scripts/backfill-tool-namespaces.ts` | a copy of the auto-assignment literals | unchanged; literals are valid | the same source-scan test over this file |
| 9 | `scripts/migrate-tool-canonical-names.ts` | the origin server's name, by SQL `UPDATE` | now normalised | no test of the script itself; it uses the function that #4 and the table tests cover |
| 10 | SQL migrations before 036 | none (`grep -rln namespaces migrations` finds only 036) | – | – |
| 11 | Own-tool rows of tool-orchestrator (BL-029, later) | will write `['tool-orchestrator']` | – | BL-029 |

## Migration 036
Listing `SELECT` (registry rows that would change, with `rewrite` or `UNUSABLE - left unchanged`; invalid namespace rows that would be deleted), backup tables (`platform_tool_registry_backup_036`, `platform_tool_namespaces_backup_036`; a row already backed up is not copied again), an idempotent `UPDATE` of `data->'namespaces'` (and `updated_at`) for rows whose list changes and would not become empty, creation of the `platform_tool_namespaces` rows of the new valid paths (fields as the registry writes them), deletion of namespace rows whose id is not a valid path, and a self-check that fails (and rolls back) if a row would still change. One transaction; `psql -v dry_run=1` ends in `ROLLBACK` instead of `COMMIT`. The helpers are `pg_temp` functions, so nothing is left in the database.

**Found by the first dry run**: my self-check called `jsonb_array_length` on a row whose `namespaces` is a string and failed; fixed (compare with `'[]'::jsonb`) before anything else relied on it.

### Throwaway PostgreSQL check (`postgres:15-alpine`, the major version staging uses; started for this test, removed afterwards with its volume)
| Scenario | Before | After run 1 | After run 2 |
|---|---|---|---|
| A. acceptance: one `Tavily Web Search` row among 6 other rows (valid, empty list, no field, not an array) and 2 namespace rows | registry 7 rows, 2 namespace rows | exactly one registry row touched (`mcp:tavily-search` → `["tavily-web-search"]`), namespace row `tavily-web-search` created (`Tavily-web-search`, toolCount 1), backup holds `["Tavily Web Search"]`; the 6 others and the 2 old namespace rows byte-identical (fingerprints below) | fingerprints of both tables identical to run 1 |
| B. edge: 2 Tavily rows, a duplicate list, nested + slashes + case + duplicates, one `["!!!"]`, one `["!!!","Ok Name"]`, one with a number in the array, one valid; 3 namespace rows of which 2 invalid | 8 registry rows, 3 namespace rows | 6 rows rewritten (`t-nested` → `["domain/creative-writing","platform/admin","b","a"]`), `t-unusable` left unchanged and reported UNUSABLE, `t-valid` untouched, 2 invalid namespace rows deleted into the backup, 7 valid ones created, `tavily-web-search` toolCount 3 | identical to run 1 |
| C. SQL helpers vs the TypeScript case table | – | 34 cases, 0 different | – |

The dry run left both databases byte-identical to their "before" state (same fingerprints, no backup tables) in A and B. Each `expect` of `bl-028-migration-check.sh` passed on the final file ("ALL CHECKS PASSED"); the script removes its container and volume on exit (checked: no leftover container, no dangling volume created that day).

### Limits stated
- The SQL was proven by those scenario runs and the equivalence run, not by mutating the SQL.
- Equality of SQL and TypeScript is checked on ASCII input. For non-ASCII letters that lower-case to ASCII (for example `İ`, the Kelvin sign) the two can differ; rows holding such names would show up in the listing before anything is changed.
- The dry run is meant to be run on staging first (BL-036). Nothing was run against staging or any shared database in this item.

## Results (counts from the runs)
| Check | Result |
|---|---|
| New and changed tests | `namespace-endpoints.test.ts` 82 tests; `tool-registry-namespaces.test.ts` 36 tests (new) |
| Mutations | 30 mutations of `namespace-endpoints.ts` (14), `tool-registry.ts` (14) and `backfill-tool-namespaces.ts` (2): **27 caught, 3 survived**. The 3 are equivalent mutants: removing `.trim()` (the whitespace becomes `-` and is stripped anyway, the TA lists "trim" so it stays), removing `validateNamespacePaths` in `updateTool` (a guard for an invariant the normalisation already guarantees), and `if (updates.namespaces !== undefined)` → `if (updates.namespaces)` (an array is always truthy) |
| Loaded runs | 3 parallel sets × 5 = **15 runs** of `src/common/mcp`, `modules/registry` and the DB-backed namespace file: every run 20 suites passed + 1 skipped (the DB file, without `DATABASE_URL`), 326 tests passed, 9 skipped |
| Root `npx jest` | **564 suites passed** (38 skipped of 602), **6618 tests passed** (was 6538), 317 skipped (one more skipped DB-backed test: four refusal tests became a four-case table plus a refusal test), 42 todo, exit 0 |
| Root `npm run build` / `npm run lint` | exit 0 / exactly the 4 baseline errors |

**A flaky test seen once**: the first full run of this item failed one test, `src/services/reflex/__tests__/reflex-executor.test.ts` › "should execute reflex successfully" (`expect(result.latency).toBeGreaterThan(0)` received 0: the executor computes `Date.now() - startTime`, which is 0 ms when the mocked tool answers within the same millisecond). It has nothing to do with this change (no file of `src/services/reflex` is touched), passed 8 of 8 when run alone and in the full rerun above. Not changed here.

## Behaviour changes to know about
1. A namespace that used to be refused (`Platform/Admin`, `/platform/admin`, `platform/admin/`, `platform//admin`) is now stored normalised; only a list with nothing usable is refused. This is TA 5.5.
2. On the wire, once migration 036 has run, the two Tavily tools (if they are the rows staging holds) change from `Tavily Web Search.<name>` to `tavily-web-search.<name>`; staging llm-bot's namespace list does not include them (TA 5.5).

## Not done here
The staging dry run and the real application of migration 036 (BL-036). They need the human's go-ahead per execution plan: the staging dry run inside `ROLLBACK` first; apply only if it shows exactly `mcp:tavily-search` and `mcp:tavily-extract` (H14).
