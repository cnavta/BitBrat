# BL-016 — Comparison route

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
- `src/services/admin-ui/modules/tools/routes/comparison.ts`: `GET /api/v1/tools/comparison?a=&b=` (+ `env`, `diff`, `refresh`). Flow: validate `env`, both references and both parameters' presence before any upstream call; resolve both configurations and read the registry snapshot in parallel; observe the **distinct** endpoints of both sides once; run the pure `compareObservations` (BL-005); answer 200 with the `Comparison` (observation summaries without advertisement lists, checked against `comparisonSchema`).
- `routes/common.ts`: `distinctEndpoints(configurations)` (shared with the catalog's `observedNames`, which now uses it instead of its own loop).
- `index.ts`: route registered.
- Test support: `__tests__/support/stub-llm-bot.ts` (moved out of `configurations.test.ts` so two files share it).

## Behaviour that matters
| Situation | Result |
|---|---|
| An endpoint fails or stalls | 200; that observation is `failed` / `partial`; the other endpoints are still compared; presence on that side is `unknown` (never `absent`), difference `indeterminate` |
| Registry unreadable | 200; `registry.available: false`; every asserted tool is `registryRecord: missing`, no canonical name; rows and differences unaffected |
| `consumer:llm-bot` unreachable | 200; that side's configuration carries `unavailable`, has no observations, every row is `unknown` on it; the other side is observed |
| Configuration with no endpoints | every row `absent` on that side (`only-b` / `only-a`) |
| Same endpoint on both sides | observed once per request, also under `refresh=1` (counted at the stub) |
| `a` or `b` missing / unparseable / a URL | 400 `invalid_request`, `details[0].path` names the parameter, no upstream call |
| `diff=1` | accepted and ignored: the response always has every row; filtering to differences is the client's job (TA 4.8 lists `diff` for comparison as a client filter) |

## Findings while testing
- The comparison rows take `registryRecord` from the registry **rows** (BL-005 design), not from the observer's per-advertisement identity. The registry IDs handed to the observer therefore cannot be seen in this response; a dedicated spy test checks the handoff (IDs of this request's snapshot, or `null` when unreadable) so the advertisement-level identity (used by the inspection route, BL-017) stays consistent with it.
- Equivalent mutant, not a gap: with the registry unavailable, `compareObservations` ignores `rows`, so passing different rows changes nothing (covered by the BL-005 unit tests).

## Tests
`__tests__/comparison.test.ts` (27), real `OrchestratorClient`, `EndpointObserver` and `ConfigurationResolver` against a stub MCP server and a stub llm-bot; only the registry snapshot is faked. Covers: response shape and observation summaries; **AC-4** same / different spelling / only-one-side and registry identity fields; `same`; **AC-6** an unasserted name equal to an asserted one is its own row; **AC-5** one row listing both endpoints of a side; **AC-7** failed endpoint (200, `failed`, others complete, no row absent on that side); partial observation; one observation per endpoint per request (default, cache, `refresh=1`); registry unreadable; asserted ID missing from the snapshot; unreachable consumer; consumer with no endpoints; `ns:` normalisation notes; `diff=1`; ordering; registry-ID handoff; caller and `refresh` passed on; validation (8 invalid inputs, each with no upstream call); `env` 409; permission gate.

## Verification
| Check | Result |
|---|---|
| `npx jest src/services/admin-ui/modules/tools/__tests__/comparison.test.ts` (the backlog's verify command) | 1 suite, 27 tests passed |
| Mutation check, 9 one-line changes to the route and `distinctEndpoints` | 6 made tests fail; 2 did not compile and were redone in type-safe form (3 variants), all caught; 1 equivalent mutant (see above). 6 + 2 + 1 = 9 |
| Tools-module tests (7 files) under 3 parallel workers x 8 runs | 24 runs, 0 failures |
| `npx tsc --noEmit -p .`; `npx eslint src/services/admin-ui/modules/tools` | clean |
| `npm run lint` | exactly the 4 baseline errors |
| full `npx jest` | 559 suites passed, 38 skipped (as at baseline), 6418 tests passed, 316 skipped, 42 todo, 0 failed (after BL-015: 558 / 6391; +1 suite, +27 tests) |

Not deployed. What is not proven until BL-019: the real tool-orchestrator's pagination and `_meta` through the SDK client, the real llm-bot's server names, and the time a full comparison takes on staging (root serves about 288 tools).
