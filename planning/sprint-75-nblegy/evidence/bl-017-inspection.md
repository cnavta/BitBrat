# BL-017 — Inspection route, including composition definitions

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
- `src/services/admin-ui/modules/tools/inspection.ts`: `InspectionService.inspect()`. `tool:` selections read the row with `tool.get`; `adv:` selections observe the named endpoint, find the name, and follow **only** the endpoint's own assertion to a registry ID (a name is never parsed). Where the tool is advertised comes from the endpoints of `a` and `b` when given, else root plus the tool's valid namespaces (at most 8). For `source: composition` it reads the definition with `composition.get` and returns each declared step.
- `routes/inspection.ts`: `GET /api/v1/tools/inspection?sel=` (+ `a`, `b`, `env`, `refresh`); `sel`, `a`, `b` and `env` are validated before any upstream call.
- `endpoints.ts` (the shared `distinctEndpoints`, moved out of `routes/common.ts`), `services.ts` (`inspection` service), `orchestrator-client.ts` (`toolErrorText`, for classification only; never shown to a browser).
- `src/types/tool-workbench.ts`: optional `description` on the inspection's `advertisements` entries.

## Resolution table (as implemented)
| Selection | Result |
|---|---|
| `tool:<id>`, row exists | `registry-tool`; `missing: []` |
| `tool:<id>`, no such row | `not-found`; `missing: ['registry-record']`; advertisements still lists endpoints (root, plus `a`/`b`) that assert this ID |
| `adv:` with assertion, row exists | `registry-tool`; `identityEvidence.registryRecord: found` |
| `adv:` with assertion, row missing | `unresolved-advertisement`; `registryRecord: missing`; `missing: ['registry-record']` |
| `adv:` without assertion | `unresolved-advertisement`; `identityEvidence: no-assertion`; `missing: ['identity']`; only that one advertisement (with its description); the registry is not asked |
| `adv:` name not advertised, or the endpoint could not be read | `not-found`; its observation (`complete` or `failed`) is shown |
| `tool.get` fails for another reason | 503 `upstream_unavailable`, `details.code` only |

## Decisions recorded (TA amended where marked)
1. **`registryRecord` of the identity evidence is decided by the authoritative `tool.get`, not by the cached snapshot**, so `resolution` and `identityEvidence` can never disagree on a stale snapshot (two tests, both directions).
2. **"Not found" detection.** `tool.get` reports an unknown ID as an `isError` result with text. It counts as not-found when the text says "not found", or when the (recent) snapshot does not list the ID whatever the wording; any other error is a 503. **To verify on staging in BL-019**: the exact text of `tool.get` for an unknown ID (the stub assumes "Tool not found: <id>", which matches `tool.get`'s own `throw new Error(...)`); if the real text differs, the snapshot fallback still gives not-found for IDs the snapshot lacks.
3. **Composition call resolution** is an exact match against registry IDs in the snapshot; no prefix or case guessing (tests: bare `get_state`, `mcp:Get_State`, `mcp:ghost` are `found: false`). When the snapshot is unavailable, each distinct reference (at most 50) is looked up with `tool.get`. `grockle.yaml` confirms that `call` values are registry IDs (`mcp:get_state`, `mcp:generate_image`); the test loads the real file.
4. **`composition.strategy`** has no source in the definition; it comes from the registry row's `sourceMetadata.composition.strategy` (TA amended). Version comes from the returned definition.
5. **A value step** (`if:`) is `kind: 'value'` with `condition` verbatim and `bindings: { then, else }`; a call step carries `when` as `condition` and `with` as `bindings`, both verbatim.
6. **A selection is exact**: a trailing space is part of the ID or name and is not trimmed (a mutation that trimmed it survived until a test pinned this).
7. **Observed endpoints**: the configured endpoints are not capped (the caller chose them); only the default set is capped at 8, skipping namespaces that are not valid paths. An `adv:` selection's own endpoint is always observed once and reused.
8. **Fields**: `present` when the row has a value; `not-recorded` for a missing value, `null`, or a blank string. `fields` has no `composition` key for a tool that is not a composition (it is not "not recorded", it does not apply). `unavailable` is only used for a composition definition that could not be read.
9. **No authorization claim**: `accessRequirements` is the row's `rbac` unchanged (`null` when absent). A test walks the response schema for the top level and `tool` and finds no field named like authorized/allowed/permitted/callable/granted.
10. Checked the registry types for credentials before returning `sourceMetadata`, `config` and `health` verbatim: they hold server names/versions, timeouts, retry policy, lifecycle and health text, and (for imports) `requestedBy` principal IDs. No tokens or URLs. `health.lastError` is free text from the orchestrator; it is shown to operators with `tool:inspect` only.

## Tests
`__tests__/inspection.test.ts` (40; real `OrchestratorClient`, `EndpointObserver`, `ConfigurationResolver` against a stub MCP server serving `tools/list`, `tool.get` and `composition.get`; the snapshot is faked; the composition fixture is the real `examples/compositions/grockle.yaml`):
- `tool:` selections: full record verbatim with field states, observations and advertisements (default endpoints root + namespaces, each once); **AC-10** bare row → `not-recorded`; blank/`null` values; unknown ID with asserting advertisements; IDs with colon/slash; exactness.
- `adv:` selections: asserted found; asserted missing; unasserted (registry not asked); names equal to registry IDs/canonical names stay unresolved; not advertised; failed endpoint.
- Endpoint choice: `a`+`b`; `a` alone; adv's own endpoint; cap of 8 with invalid namespaces skipped; a failing endpoint does not fail the inspection.
- Compositions: **AC-9** grockle (steps, kinds, both calls resolved, condition and bindings verbatim, `declared`, version 2, strategy, returns); no prefix guessing; three unreadable-definition cases (`composition.get` error, no steps, not an object) → `unavailable` + `composition-definition` with the rest of the record; no snapshot → per-reference lookups; no composition read for other tools.
- Registry read: authoritative vs stale snapshot (both directions); 503 with code only (no upstream text); wording fallback; non-row reply.
- Access requirements; validation (9 invalid inputs, each with no upstream call), `env` 409, permission gate; caller and `refresh` passed on and `x-user-id: admin-ui:<uid>` sent.

## Verification
| Check | Result |
|---|---|
| `npx jest src/services/admin-ui/modules/tools/__tests__/inspection.test.ts` (the backlog's verify command) | 1 suite, 40 tests passed |
| Mutation check, 18 one-line changes to `inspection.ts` and its route | 16 made tests fail on the first run; 1 did not compile and was redone by hand (caught); 1 survived (`trim()` of the selection), which led to the exactness test and was then caught. (A 19th entry in my list never applied because its target text did not exist; it is not counted.) |
| Tools-module suites (7 files, 157 tests) under 3 parallel workers x 7 runs | 21 runs, 0 failures |
| `npx tsc --noEmit -p .`; `npx eslint src/services/admin-ui src/types/tool-workbench.ts` | clean |
| `npm run lint` | exactly the 4 baseline errors |
| full `npx jest` | 560 suites passed, 38 skipped (as at baseline), 6458 tests passed, 316 skipped, 42 todo, 0 failed (after BL-016: 559 / 6418; +1 suite, +40 tests) |

Not deployed. Not proven until BL-019: the real wording of `tool.get`'s "not found" error, the real shape of `composition.get` (the code reads `metadata` and `spec.steps` as `src/common/composition/types.ts` defines them), and the real `grockle` row on staging (five namespaces, so the default endpoint set is root plus five).
