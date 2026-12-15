# BL-014 — Orchestrator client and endpoint observer with caching

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
All under `src/services/admin-ui/modules/tools/`.

| File | Content |
|---|---|
| `orchestrator-client.ts` | `OrchestratorClient`: `callTool(name, args, {uid, correlationId?})` (root `/mcp`, bare own-tool name, parses the JSON text result; headers `Authorization: Bearer <MCP_AUTH_TOKEN>` (omitted when unset), `x-user-id: admin-ui:<uid>`, `x-correlation-id` (given or a new UUID); one retry on `unreachable` only) and `withEndpoint(endpoint, fn)` (one MCP session to root or a namespace endpoint, always closed in `finally`). One timeout bounds the whole session, connect included (`DEFAULT_CALL_TIMEOUT_MS` = 10 000 unless configured); it is enforced by the SDK request timeout, by an abort signal on every fetch, and by a race, so an endpoint that ignores all three still cannot hold a capture. `OrchestratorError` with code `timeout|unauthorized|unreachable|http|protocol|tool_error`; messages are fixed text (no host, port, credential or SDK message), the raw error is only `cause`. |
| `observer.ts` | `EndpointObserver.observe(endpoint, {registryIds, refresh?})` and `observeMany`. Reads `tools/list` one page at a time (`client.request`, not `listTools()`, which aggregates pages inside the SDK and would hide a failure after the first page). States: all pages → `complete`; failure after ≥1 page → `partial` with the pages read; failure before any → `failed`; `-32601` on `tools/list` after a successful `initialize` → `complete`, zero advertisements (`-32601` on `initialize` itself is `failed`). Page cap 64 (a cursor loop ends as `partial` with a `protocol` error). Never throws. Identity from `readRegistryMeta` only. |
| `shared-cache.ts` | `SharedCache` (TTL, cacheable predicate, shared in-flight load, `refresh`) and `Semaphore`. BL-015 reuses `SharedCache` for the `tool.list` snapshot (TA 4.5). |

## Decisions recorded
1. **The cache holds the capture, not the resolved observation.** `registryRecord` (found/missing) depends on the registry snapshot of the request, so it is resolved on every `observe` call. A cached capture can therefore never carry a stale answer; a test covers it. `registryIds: null` (snapshot unreadable) gives `missing` for every asserted ID, the convention `compare.ts` already uses.
2. **A joined in-flight capture reports `fromCache: false`** (it was captured for this request); only a stored value reports `true`. A refresh that fails removes the stale entry rather than leaving it to be served again.
3. **Partial results survive the timeout race.** Pages are accumulated outside the session, so when the deadline fires after the first page the observation is `partial` with those pages, not `failed`.
4. `tool_error` (an `isError` result from `callTool`) is not an observation code; if it ever reached the observer it is reported as `protocol`.
5. `callTool` and `observe` share one timeout setting for now; BL-015 wires `ADMIN_UI_OBSERVE_TIMEOUT_MS` (default 10 000, the TA's 10 s) into it.

## Test support
`__tests__/support/stub-mcp-server.ts`: a scriptable Streamable-HTTP MCP endpoint bound to `127.0.0.1` (the loopback-proxy collision documented in `evidence/bl-013-authentication.md` applies to any wildcard listener). It records requests, can stall, answer an HTTP status, answer a JSON-RPC error, or cut the connection (`dropNext`).

**Jest config change**: `jest.config.js` gets `'/__tests__/support/'` in `testPathIgnorePatterns`. Jest's default `testMatch` treats every file under `__tests__` as a suite, so the helper first failed with "Your test suite must contain at least one test" (found by running the folder, not by the two named test files). `tsconfig.json` already excludes `**/__tests__/**` from the build, so the helper is neither built nor run. No existing test lives under a `support` folder (searched `src`, `tests`, `tools`).

## Tests
| File | Count | Proves |
|---|---|---|
| `__tests__/orchestrator-client.test.ts` | 14 | bare-name call on `/mcp` with the arguments; the three headers; generated correlation id; no `Authorization` without a token; `tool_error` without leaking tool text; non-JSON result is `protocol`; 401 → `unauthorized`, 500 → `http` with status; timeout bounded; no retry on timeout or HTTP error; one retry on a cut connection succeeds (2 `initialize` calls); two cut connections → `unreachable` after exactly 2 attempts, no host or token in the message; closed port → `unreachable`; base URL with or without `/mcp`; default timeout is 10 s |
| `__tests__/observer.test.ts` | 29 | states (complete over 3 pages, partial on HTTP failure and on a stall after page 1, failed, `-32601` after initialize, `-32601` on initialize is not empty, timeout, 401 and 403, cut connection, page cap, malformed reply); fields (schema parse, timing, `fromCache`, `path` for root and a nested namespace, no host/port/token in success or failure JSON, bearer on every request); identity (found, missing, `no-assertion`, six malformed shapes, a name equal to a registry ID stays unresolved, snapshot unavailable, description kept or omitted); cache (TTL boundary with an injected clock, per endpoint, failed and partial not cached, `refresh` replaces, failed refresh drops the stale entry, `registryRecord` resolved per request, two concurrent requests → 1 `initialize` and 1 `tools/list`, 12 endpoints → exactly 8 running and 8 `initialize` calls until released, order preserved); client closed after complete / failed / timeout and not created on a cache hit |

## Verification
| Check | Result |
|---|---|
| `npx jest src/services/admin-ui/modules/tools/__tests__/observer.test.ts src/services/admin-ui/modules/tools/__tests__/orchestrator-client.test.ts` (the backlog's verify command) | 2 suites, 43 tests passed |
| Stability: `npx jest src/services/admin-ui/modules/tools` run 15 times in a row (after moving the helper) | 0 failures |
| Mutation check (10 one-line changes, one at a time, sources restored after each): `-32601` guard without the "after initialize" condition; cache everything; no `partial`; `registryRecord` always `found`; parallel limit 9; no in-flight sharing; no TTL expiry; failed refresh keeps the entry; no `client.close()`; 403 not `unauthorized` | all 10 made at least one test fail. Also, earlier: retry on every error (not just `unreachable`) failed "does not retry a timeout or an HTTP error". |
| `npx tsc --noEmit -p .`; `npx eslint src/services/admin-ui/modules/tools jest.config.js` | clean |
| `npm run lint` | exactly the 4 baseline errors (`no-case-declarations`; `scope-resolver.ts:167`, `test-migration.ts:177,182,206`) |
| full `npx jest` | 554 suites passed, 38 skipped (as at baseline), 6338 tests passed, 316 skipped, 42 todo, 0 failed (after BL-013: 552 suites / 6295 tests; +2 suites, +43 tests) |

Not deployed. No staging contact: the observer and client are exercised only against a local stub. Whether the real SDK client behaves identically against the deployed tool-orchestrator is checked in BL-019 (API walk on staging).
