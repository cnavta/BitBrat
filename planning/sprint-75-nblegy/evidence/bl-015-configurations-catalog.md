# BL-015 — Configuration resolution and the configurations and catalog routes

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
Under `src/services/admin-ui/modules/tools/`:

| File | Content |
|---|---|
| `registry-snapshot.ts` | `RegistrySnapshotService`: one `tool.list` read, cached `ADMIN_UI_REGISTRY_TTL_MS` through `SharedCache` (BL-014); failed reads are `available: false` and not cached; `parseToolList` keeps the catalog fields, drops rows without a string `id` (counted in a warn log), shows a missing canonical name as empty rather than inventing one. |
| `configurations.ts` | `ConfigurationResolver`: `root`; `ns:` list through `parseNamespaceList` (notes returned unchanged); `consumer:llm-bot` from llm-bot `GET /_debug/mcp` (5 s timeout, 1 MB body cap): `tool-orchestrator` → `root`, `tool-orchestrator:<ns>` → `ns:<ns>`, other servers ignored, zero matches → `endpoints: []` with the "(no tool-orchestrator connection)" label, unreachable / HTTP error / stall → `unavailable: consumer_unreachable`, bad body → `consumer_response_invalid`. Messages never carry the host. Verified against the code: `/_debug/mcp` returns `servers` as an object keyed by server name with a `status` field (`src/common/mcp/stats-collector.ts`), as the TA assumed. |
| `catalog.ts` | pure `queryCatalog`, `buildFacets`, `namespaceCounts`, `normalizeNamespaceFilter`, `inNamespace`. |
| `routes/configurations.ts`, `routes/catalog.ts`, `routes/common.ts` | `GET /configurations`, `GET /catalog`; shared `route`, `parseQuery`, `assertEnvironment`, `callerOf`, `parseConfigParam`, `sendJson`. |
| `services.ts`, `index.ts` | `createToolsServices`; `createToolsModule(overrides)` (tests replace the registry, observer or resolver); `toolsModule` is `createToolsModule()`. |
| `src/types/tool-workbench.ts` | `configurationsResponseSchema`. |

## Decisions recorded (TA amended where marked)
1. **`/configurations` also answers when the registry cannot be read**: 200, `namespaces: []`, `registry: { available: false }`, presets intact. (TA amended: `registry` and `refresh` added to the response/query.)
2. **`namespaces` lists every valid namespace and each ancestor**, with the rows that endpoint carries (itself or anything beneath), because `/mcp/domain` serves `domain/creative` even if no row is tagged exactly `domain`. A stored namespace that is not a valid path (uppercase, stray slashes, spaces) cannot be written as `ns:<path>` and is not offered; the catalog facets still show it as stored. Normalising stored data is BL-028. All statuses are counted.
3. **Facets describe the whole snapshot**, `total` describes the filter (TA amended).
4. **`limit` above 500 is capped, not refused** (acceptance says "capped"); zero, negative, fractional and non-numeric values are 400. Records are ordered by ID so paging is stable (TA amended).
5. **Both `a` and `b` are validated before any upstream read**, so a bad `b` costs no registry call. Any `a`/`b` that does not parse is 400 `invalid_request` with `details[0].path` naming the parameter.
6. **`observedNames` is computed from the same snapshot**: the observer receives the snapshot's ID set, so `registryRecord` agrees with the catalog the caller sees. The same endpoint named by `a` and `b` is observed once. With an unreadable registry the answer is 503, not names without identity. A failed endpoint contributes no names (its state is shown by the comparison route, BL-016).
7. **`sendJson` checks every response against its schema and a mismatch is a 500 `internal_error`.** Using `schema.parse` would have thrown a `ZodError`, which the API error handler reports as the caller's 400. A test proves it.
8. The caller's `uid` is passed to the registry read (`x-user-id: admin-ui:<uid>` on the first read of a TTL window; a cached snapshot is shared by everyone).
9. Dead code removed after the mutation pass: the de-duplication of endpoints in the llm-bot mapping (server names are unique keys and the mapping is one-to-one, so no endpoint can repeat).

## Test infrastructure changes
- **`jest.config.js`** (BL-014): `/__tests__/support/` is ignored as a test path.
- **`src/services/admin-ui/modules/tools/__tests__/support/api-harness.ts`**: the real `mountApi` (no-store, permission gate, error handler, settings loader) with a fixed principal and injected collaborators.
- **`src/common/__tests__/support/loopback-client.ts` + `loopback-client.test.ts` (6 tests)**: see the correction below. Used by the harness and by the three BL-012/013 supertest files, whose call sites changed from `client(app)` to `(await client(app))`.

### Test flake found, and a wrong claim of BL-013 corrected
Under three parallel Jest runs my new catalog test failed once in 36 runs with `socket hang up`. Cause: `server.listen(0, '127.0.0.1')` leaves `server.address()` null until the `listening` event, so supertest (which builds its URL at request time) calls `listen(0)` itself, on the wildcard address, and Node keeps that handle. I confirmed it by recording `req.socket.localAddress`: `::ffff:127.0.0.1` (wildcard) for the pattern used since BL-013, `127.0.0.1` only after waiting for `listening`. So the BL-013 fix had not worked, and its "60 runs, 0 failures" was luck. `evidence/bl-013-authentication.md` now says so. The shared async helper fixes it, and `loopback-client.test.ts` asserts the mechanism (first request served on `127.0.0.1`) rather than a failure rate. After the change: 36 runs (3 workers in parallel x 12) of every file that uses the helper, 0 failures.

## Tests
| File | Count | Proves |
|---|---|---|
| `__tests__/configurations.test.ts` | 17 | resolver: root; `ns:` normalisation, the notes equal `parseNamespaceList`'s own, no llm-bot call; no valid entry / unknown consumer / URL text refused; consumer mapping (root, namespaces incl. nested, other servers ignored, statuses, connection list); zero matches; unknown status; invalid namespace in a server name noted not mapped; unreachable (closed port, no host in the message), HTTP 503, stall past the timeout, six bad bodies, oversize body; trailing slash on `LLM_BOT_URL`. Route: presets, namespaces with ancestors and counts, invalid stored namespaces not offered, unreachable llm-bot is 200 with that preset unavailable, unreadable registry is 200 with `registry.available: false`, caller and `refresh` passed on, `env` mismatch 409 with `details.environment` (and `env=` 400), permission gate |
| `__tests__/catalog.test.ts` | 19 | pure logic (case-insensitive ID/canonical-name match and nothing else, whole-segment `ns`, filters combine, ordering and paging, facets, ancestor counts, namespace normalisation) and the route: AC-1 fields; `ns`/`source`/`status`; limit default 100, cap 500, offset, bad numbers 400; facets/total; **AC-3** no match 200 vs unreadable registry 503 `catalog_unavailable` (distinguishable, no host); **AC-2** `observedNames` only with `a` or `b` plus `q`, fields, ordering, registry IDs passed to the observer, distinct endpoints, a failed endpoint, `refresh`, 503 without a registry; bad `a`/`b` 400 before any upstream call; `env` 409; caller/refresh; a response that breaks its schema is 500 |
| `__tests__/registry-snapshot.test.ts` | 11 | row parsing; TTL; `refresh`; one read for concurrent callers; failure not cached, code reported, message not logged; unexpected payload and foreign errors are `protocol` without their text; dropped-row log |
| `src/common/__tests__/loopback-client.test.ts` | 6 | first request served on `127.0.0.1`; shared server per app, also for simultaneous callers; separate apps; closing refuses connections; closing one app leaves others |

## Verification
| Check | Result |
|---|---|
| `npx jest src/services/admin-ui/modules/tools/__tests__/configurations.test.ts src/services/admin-ui/modules/tools/__tests__/catalog.test.ts` (the backlog's verify command) | 2 suites, 36 tests passed |
| BL-012/013/014 suites and the new helper (`src/apps/admin-ui-service.test.ts`, `src/services/admin-ui`, `src/common/__tests__/base-server-root-route.test.ts`, `loopback-client.test.ts`) | 10 suites, 182 tests passed |
| Mutation check, 20 one-line changes (namespace prefix match, case folding, description searched, invalid-namespace filter, ordering, limit cap, 503 code, `q` guard, endpoint de-dup in `observedNames`, registry IDs passed, `env` check, schema check, namespaces when unreadable, server-name validation, zero-match label, `tool-orchestrator` match, body cap, failed snapshot cached, empty ID kept) | 19 made at least one test fail (the `q` guard first only as a compile error, so it was redone in two type-safe forms, both caught by tests); 1 survived because it was dead code (decision 9) and was removed |
| `npx tsc --noEmit -p .`; `npx eslint` on the changed trees | clean |
| `npm run lint` | exactly the 4 baseline errors (`scope-resolver.ts`, `test-migration.ts`) |
| full `npx jest` | 558 suites passed, 38 skipped (as at baseline), 6391 tests passed, 316 skipped, 42 todo, 0 failed (after BL-014: 554 / 6338; +4 suites, +53 tests = 17 + 19 + 11 + 6) |

Not deployed. No staging contact: llm-bot and tool-orchestrator are stand-ins. What is not proven until BL-019: that the real llm-bot answers `/_debug/mcp` with these server names on staging, and that the real `tool.list` payload (about 300 KB, 259 rows at baseline) parses without dropped rows.
