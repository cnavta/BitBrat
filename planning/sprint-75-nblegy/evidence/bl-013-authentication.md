# BL-013 — Token authentication, session cookie, dev auto-grant, permission middleware

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
| Area | Change |
|---|---|
| Shared auth | `AuthService`, the Firestore and document-store token stores and `createApiTokenStore` moved to `src/common/auth/api-token-auth.ts`; `src/services/api-gateway/auth.ts` re-exports them and keeps the api-gateway-only `DEV_AUTO_GRANT_PREFIXES` / `devAutoGrantPermissions`. New in the shared file: `hashApiToken`, `AuthService.authenticateHash(hash)` (a session holds the row ID, not the token), and an optional constructor option `cacheTtlMs` (default 5 minutes as before; 0 = no cache). `authenticate(token)` now hashes and calls `authenticateHash`. |
| Dependency | `cookie` `^0.7.2` added to `package.json` and to the root entry of `package-lock.json` (one line each; the lockfile's `node_modules/cookie` 0.7.2 entry already existed through express, so `npm ls` shows it deduped). `src/types/cookie.d.ts` types the two functions used (0.7.x ships no types; same approach as `js-yaml.d.ts`). |
| Session | `auth/session.ts`: `sessionCookie` / `clearedSessionCookie` / `readSession` / `isHttps`. Cookie `bb_admin_session` = signed token (`issueToken`) of `{uid, method, tokenId?}`; HttpOnly, SameSite=Lax, Path=/, Secure over HTTPS (`x-forwarded-proto` or socket), Max-Age = `ADMIN_UI_SESSION_TTL_HOURS`. |
| Principal | `auth/principal.ts`: `createPrincipalResolver`: bearer, else verified session cookie (api-token sessions re-read the row each request), else dev `dev:local`, else nobody. `auth/api-token-auth.ts`: `TokenAuthenticator` adapter, fails closed (a store error is "not authenticated", logged without the token). `auth/permissions.ts`: `allModulePermissions`. |
| Gate | `auth/require-permission.ts`: 401 `unauthenticated`; 403 `forbidden` with `details: {uid, permission}`; else `res.locals.principal`. `mountApi` puts it in front of **every module's whole `/api/v1/<id>` tree**. |
| Routes | `auth/login-routes.ts`: `POST /auth/token` (JSON only; zod body; 401 for an invalid token without a cookie), `POST /auth/logout` (JSON only; clears cookie), `no-store` on `/auth`, unknown `/auth/*` and errors use the `/api` envelope. |
| Service | `admin-ui-service.ts`: token verifier injected (`tokenVerifier` option) or created on first use from the `documentStore` resource with `cacheTtlMs: 60_000` (the 60 s permission cache of TA 7.5); `admin_ui.dev_auto_grant_enabled` (warn) at startup when `ADMIN_UI_DEV_AUTO_GRANT=true`. |

## Decisions recorded
1. **An unauthenticated request to an unknown route inside a module is 401, not 404** (the gate covers the whole module tree, so a caller without credentials cannot probe which routes exist). With the permission it is 404 as before. The BL-012 test that listed `/api/v1/tools/unknown` among 404 paths was changed: that path now has its own test with the dev grant, and the 401 case is in the auth tests. Paths outside modules (`/api/unknown`, `/api/v1/unknown`) stay 404 for everyone.
2. **Invalid credentials are never replaced by the dev grant**: an `Authorization` header that is not a valid bearer, or a bearer for an unknown token, is 401 even with `ADMIN_UI_DEV_AUTO_GRANT=true`. A session cookie that does not verify counts as no cookie (so a stale cookie does not lock out a local developer).
3. A session whose `method` is not `api-token` resolves to nobody until BL-031 adds OAuth sessions (no code path issues such a cookie yet).
4. No rate limit on `POST /auth/token`: tokens are 256-bit random values hashed with SHA-256, so guessing is not practical; noted for the verification report.
5. Session permissions for api-token sessions come from the token row's own `permissions` only (as for bearer requests), never from the user ID.

## Tests
| File | Count | Proves |
|---|---|---|
| `src/services/admin-ui/auth/__tests__/auth.test.ts` | 29 | AC-14 (401 / 403 with `details.uid` / 200 on a module route, bad bearer, malformed header, whole-tree gate, session route stays open, a failing store is 401); sign-in sets the cookie with the required attributes and `tokenId` (never the token), Secure over HTTPS, cookie requests are authenticated, deleting the token row ends the session, a revoked permission is seen on the next request, unknown token 401 without cookie, non-JSON content type and bad bodies rejected, forged / tampered / wrong-key / expired cookies rejected, logout clears the cookie; dev auto-grant off by default, on only for the exact value `true`, startup warning, does not replace invalid credentials; **log capture** over a sign-in, a failed sign-in, an anonymous denial, a forbidden denial, a cookie request and a bearer request finds none of: the three tokens, the wrong token, the cookie value, the session secret, `MCP_AUTH_TOKEN`, the token row IDs, the database password |
| `src/common/auth/__tests__/api-token-auth.test.ts` | 9 | old path re-exports the same classes; `hashApiToken`; `authenticateHash`; `cacheTtlMs` default / 0 / fake-timer expiry |
| BL-012 service tests | 31 | still pass after the two changed expectations above |

## Verification
| Check | Result |
|---|---|
| `npx jest src/services/admin-ui/auth src/common/auth src/services/api-gateway src/apps/api-gateway` (the backlog's verify command) | 11 suites, 114 tests passed; api-gateway suites pass unchanged |
| `npx tsc --noEmit -p .`; `npx eslint` on changed files | clean |
| full `npx jest` | 552 suites passed, 38 skipped (as at baseline), 6295 tests passed, 42 todo, 0 failed (after BL-012: 550 / 38 / 6257) |

Not deployed. Staging: the first deploy (BL-042) must find the dev MCP's `api_tokens` row and grant it `tool:inspect`; until then every `/api/v1/tools/*` call from an agent answers 403 with the owner's `uid` in `details`.

## Test flake found and fixed (environment, not product) — CORRECTED in BL-015: the fix below did not work as described
While counting tests, `src/apps/admin-ui-service.test.ts` failed once in 5 isolated runs. A 40-run loop reproduced it twice (runs 30 and 35): one response body was `Proxy key is missing or incorrect` (a message no code in this repo produces), the other was `socket hang up`. Cause: this environment runs an IDE proxy on loopback; supertest's `request(app)` listens on the wildcard address, so the OS can hand out a port number that the proxy already holds on `127.0.0.1`, and the request reaches the wrong server. The tool-orchestrator harnesses of BL-007, BL-010 and BL-011 already bind `127.0.0.1` explicitly and are not affected.

Fix: the three supertest-based files I wrote (`admin-ui-service.test.ts`, `auth/__tests__/auth.test.ts`, `common/__tests__/base-server-root-route.test.ts`) now use one `127.0.0.1`-bound listener per app (a 10-line helper in each file, closed in `afterEach`). After the change: 60 consecutive runs of the three files, 0 failures (before: 2 of 40). That is strong evidence, not proof, because the collision is rare. The other 17 suites that use supertest were not changed; they make far fewer requests, and the full suite passed three times in a row.

### Correction (found in BL-015, 2026-12-12)
The fix described above did not do what it claims. `server.listen(0, '127.0.0.1')` resolves the host name asynchronously, so `server.address()` is still `null` when supertest builds the first request in the same tick. supertest then calls `listen(0)` itself, on the wildcard address, and Node keeps that wildcard handle. Observed directly: with the pattern used in this item the request is served on local address `::ffff:127.0.0.1` (wildcard listener), exactly as with a plain `request(app)`; only after waiting for the `listening` event is it `127.0.0.1`. So the three files were still exposed to the port collision, and the "60 runs, 0 failures" result was luck, not evidence of a fix (the earlier rate was 2 in 40). I wrote "strong evidence, not proof" without having checked what address served the requests; that check is what was missing.

Proper fix (BL-015): one shared helper, `src/common/__tests__/support/loopback-client.ts`, whose `loopbackClient(app)` is async and resolves only after `listening`; the three files and the tools-module harness use it (`(await client(app)).get(...)`). `src/common/__tests__/loopback-client.test.ts` (6 tests) asserts the mechanism instead of a failure rate: the first request, made right after creation, is served on `127.0.0.1` and not on the wildcard address; one server per app, shared by concurrent callers; closing refuses connections. After the change: 36 runs (3 parallel workers x 12) of every file that uses the helper under CPU load, 0 failures. The 17 other suites that use plain `request(app)` were not changed.
