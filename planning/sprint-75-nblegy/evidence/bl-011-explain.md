# BL-011 — Explanation read `tool.advertisement.explain`

**Date**: 2026-12-11 · **Request**: REQ-007 · **Result**: done

## Change
- `modules/advertisement/explain.ts` — `explainAdvertisement({toolId, endpoint}, deps)`, no I/O of its own (dependencies injected: `getTool`, `isServable`, `rootRows`, `queryNamespacePrefix`, `rootCap`, `now`). Order of evaluation (TA 5.6): endpoint reference valid; row found (`not-found`); `isServableTool` (`status-not-servable`, detail `status`); candidate list built as the serving path builds it (root: cache rows filtered servable; namespace: the registry's `queryToolsByNamespacePrefix` result filtered servable, else `not-in-namespace` with the row's namespaces as detail); then `planAdvertisements` decides `advertised` (name, derivation) or the omission (`over-cap` with `{cap, servable}`, `duplicate-name`, `missing-canonical-name`, `invalid-name`).
- `tool-orchestrator-service.ts`: `registerAdvertisementExplainTool()` registers the own tool `tool.advertisement.explain` (input `toolId`, `endpoint`), called from `registerMcpTools()`; an invalid endpoint reference or empty tool ID returns `isError: true` with `{error}`. Registered tool count log 18 → 19. Read-only, no roles.

## Decisions recorded
- Root is served from the in-memory cache, so a row that exists in the registry but is absent from the cache is reported `not-found` for root (the endpoint does not serve it); this is a short window after a registry change. Documented in `explain.ts`.
- `ownTools: []` is passed to the plan: an own tool is appended after registry tools and can never take a registry tool's name, so it cannot change a registry tool's outcome.

## Tests
| File | Proves |
|---|---|
| `modules/advertisement/__tests__/explain.test.ts` (22 incl. table cases) | One test per outcome (`advertised` incl. `abbreviated`/`truncated`, `not-found`, `status-not-servable`, `not-in-namespace`, `over-cap`, `duplicate-name`, `missing-canonical-name`, `invalid-name`); `not-in-namespace` follows the registry query, not a second prefix test (both directions shown); a Bit-stopped deprecated and a degraded tool are advertised; invalid endpoint references (including a URL and `consumer:llm-bot`) and an empty tool ID are errors; only `getTool` and the namespace query are called. |
| `__tests__/mcp-advertisement-explain.test.ts` (6) | Real SDK client: the explain tool is advertised on root; the `advertisedName` it returns for root and for three namespace endpoints equals the name the client sees for that registry ID (matched through the BL-010 `_meta`); not-in-namespace / not-found / status-not-servable over MCP; invalid endpoint → `isError` with `{error}` and no outcome; the registry fake has no write methods, so a write would fail the test. |

## Verification
| Check | Result |
|---|---|
| `npx jest src/apps/tool-orchestrator-service -t explain` (the backlog's verify command) | 28 passed |
| new files in full (`modules/advertisement` + `mcp-advertisement-explain`) | 3 suites, 67 tests passed (builder 39, explain 22, real-client 6) |
| `npx jest src/apps src/common/mcp src/common/profiles` | 98 suites passed, 16 skipped (as before), 1157 tests passed, 0 failed |
| `npx tsc --noEmit -p .`; `npx eslint` on changed files | clean |

Not deployed. `tool.advertisement.explain` becomes a new root tool (and, when BL-029 lands, gets a registry row). Docs: BL-032.
