# BL-018 — Explanation route

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
- `src/services/admin-ui/modules/tools/routes/explanation.ts`: `GET /api/v1/tools/explanation?tool=&endpoint=` (+ `env`). It calls tool-orchestrator's `tool.advertisement.explain` with exactly `{ toolId, endpoint }` and passes the answer on **unchanged**. admin-ui works out no reason itself.
- `src/services/admin-ui/modules/tools/index.ts`: the route is registered with the module's logger (`ToolsServices` has no logger field, so the route takes one as an argument).
- `src/types/tool-workbench.ts`: `explanationUnknownSchema` (`{ outcome: 'unknown', message }`), `ExplanationUnknown`, and `explanationResponseSchema` (the union of the orchestrator's explanation and the unknown answer).

## Behaviour (as implemented)
| Situation | Answer |
|---|---|
| Orchestrator returns an explanation (`advertised` or `omitted`) | 200, the payload exactly as received, including fields the schema does not know (a test sends an extra nested field and sees it again) |
| Any failure to read it: HTTP error, rejected credential, tool error, method not found, cut connection | 200 `{ outcome: 'unknown', message: 'The explanation could not be read: <fixed text>' }`; the failure code (never the upstream text) is logged at `warn` |
| Reply is not JSON, not an object, or not a recognisable explanation (missing fields, unknown `outcome`) | the same `unknown` answer |
| An error that is not an `OrchestratorError` | `unknown` with the generic text "tool-orchestrator could not be asked"; its own message is never shown or logged (a test uses a message carrying an address) |
| `tool` missing, empty, over 500 characters or repeated; `endpoint` missing, empty, not a reference, not normalised, with `//`, a URL, or a list | 400 `invalid_request`, `details[0].path` names the parameter, no upstream call |
| `env` other than the server's environment | 409 with `details.environment`, before any read |
| No principal / no permission | 401, before any read |

The `unknown` answer carries no `reason`, `advertisedName`, `derivation`, `detail`, `toolId`, `endpoint` or `evaluatedAt`; a test checks each key is absent, so the browser cannot show a cause nobody established. The success response carries `Cache-Control: no-store` (tested; a mutation that set another value is caught); the `unknown` answer goes through the same middleware but its header is not asserted.

## Decisions recorded
1. **Pass-through, not re-serialisation.** The payload is checked with `explanationSchema.safeParse` only to decide *whether* to pass it on; the parsed copy is not returned, because Zod would strip fields. A mutation that returned the parsed copy fails a test.
2. **Failure is 200 `unknown`, not a 5xx** (backlog acceptance), so one unreadable explanation does not look like a broken page.
3. **The `tool` ID is opaque**: it is sent byte for byte (case, spaces, `:` and `/` untouched). admin-ui never parses it.
4. **The endpoint is normalised before it is sent**: `parseEndpointRef` then `formatEndpointRef`, so the orchestrator only ever gets a validated reference.

## Tests
`__tests__/explanation.test.ts` (28; real `OrchestratorClient` against the scriptable stub MCP server, real `mountApi`, fixed principal): pass-through for advertised and omitted; unknown extra fields kept; exact arguments, caller header and bearer; a tool ID with `:`/`/`; a tool ID with mixed case and surrounding spaces; 9 failure cases (each asserts whether the orchestrator's `tools/call` was actually reached, so a case about the reply cannot silently fail earlier); the plain-`Error` case; log content; 11 validation cases; `env` 409; permission gate.

## Verification
| Check | Result |
|---|---|
| `npx jest src/services/admin-ui/modules/tools/__tests__/explanation.test.ts` (the backlog's verify command) | 1 suite, 28 tests passed |
| Mutation check, 16 one-line changes to `explanation.ts` and the registration | first run: 12 caught, **4 survived**; after the fixes below: **16 caught, 0 survived** |
| Tools-module suites (8 files, 185 tests) under 3 parallel workers x 6 runs | 18 runs, 0 failures |
| `npx tsc --noEmit -p .`; `npx eslint src/services/admin-ui src/types/tool-workbench.ts` | both exit 0, no output |
| `npm run lint` | exactly the 4 baseline errors (`src/services/utility/scope-resolver.ts:167`, `tools/brat/src/test-migration.ts:177,182,206`, all `no-case-declarations`) |
| full `npx jest` | 561 suites passed, 38 skipped (as at baseline), 6486 tests passed, 316 skipped, 42 todo, 0 failed, exit 0 (after BL-017: 560 / 6458; +1 suite, +28 tests) |

## What the mutation check found in my own tests
The first run let 4 mutations survive. Two were real gaps, two were a defect in the test file:
- **Leaked stub state (defect in my test).** `StubMcpServer.reset()` clears recorded requests and `dropNext` but **not `handlers`**. The failure table sets an `initialize` handler (500, then 401) in its first two cases, and that handler stayed in place for every later case. Those later cases (tool error, bad JSON, not an explanation, unknown outcome, not an object) therefore failed at `initialize` and returned `unknown` **for the wrong reason**, and a mutation that removed the schema check (`body = payload`) and one that added a `reason` to the schema-mismatch answer both passed. Run on its own (`-t`) the schema-check mutation was caught, which exposed the order dependence. Fix: `mcp.handlers = {}` in `beforeEach`, plus the "reaches the orchestrator" assertion per row. Both mutations are now caught (3 failing tests each).
- **Tool ID touched (real gap).** Every ID in the tests was lower-case, so lower-casing the `tool` argument passed. A test with a mixed-case, space-padded ID now catches it.
- **Non-`OrchestratorError` text (real gap).** Nothing made `callTool` throw a plain `Error`, so using `err.message` for any `Error` passed. A test now injects a client that throws one with an address in its message.

I read the handler assignments in the other suites that use the stub: `observer.test.ts` and `orchestrator-client.test.ts` reset `handlers` wholesale; `comparison.test.ts` and `inspection.test.ts` assign only `list`/`call`, in `beforeEach`, so nothing carries over. No change was needed there. `stub-mcp-server.ts` itself is unchanged.

Not deployed. Not proven until BL-019: the real shape of `tool.advertisement.explain`'s output through the SDK client on staging, and what the orchestrator says for a tool ID or endpoint it does not know (the route treats any such answer that is not a recognisable explanation as `unknown`).
