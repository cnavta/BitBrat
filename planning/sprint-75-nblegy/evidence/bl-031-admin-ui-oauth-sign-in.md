# BL-031 — admin-ui OAuth sign-in and permissions for signed-in humans

**Date**: 2026-12-12 · **Request**: REQ-008 (the latest request; BL-031 is part of the approved backlog, REQ-006) · **Result**: done in code and tests; **not deployed**, not yet seen with a real provider (BL-042 and BL-037 deploy, BL-039 signs in on staging)

## What was added
| Where | Change |
|---|---|
| `src/services/admin-ui/auth/oauth-login.ts` (new) | `GET /auth/login/:provider?return_to=` (nonce cookie, 302 to oauth-flow with a signed request) and `GET /auth/callback` (`?assertion=` or `?error=`); `oauthSignInEnabled`, `loginReturnTo`, `ADMIN_UI_LOGIN_CLIENT` (`admin-ui`) |
| `auth/login-nonce.ts` (new) | Nonce cookie `bb_admin_login`: HttpOnly, SameSite=Lax, `Path=/auth`, 600 s, Secure only over HTTPS; `newLoginNonce` (32 random bytes), `readLoginNonce` (refuses values over 200 characters) |
| `auth/jti-store.ts` (new) | `JtiStore`: an assertion's `jti` is accepted once, kept until its own `exp`; bounded at 10 000 entries (fails closed when full) |
| `auth/permission-resolver.ts` (new) | `PermissionResolver`: operators, then the READ-ONLY `auth_users` row through `ADMIN_UI_ROLE_PERMISSIONS`, 60 s cache per ID, at most 1000 IDs |
| `auth/principal.ts` | Sessions with method `oauth:twitch` / `oauth:discord` resolve through the `PermissionResolver`; the provider must still be in `ADMIN_UI_LOGIN_PROVIDERS` |
| `auth/session.ts` | `readSession` refuses an `oauth:<p>` session whose `uid` does not start with `<p>:` |
| `auth/login-routes.ts` | Mounts the two sign-in routes before the `/auth` 404; `jtis` is a required dependency |
| `src/apps/admin-ui-service.ts` | New option `users?: UserLookup`; the default is `DocumentStoreUserRepo` over the `documentStore` resource, created on first use (resources start after the constructor); builds the resolver and one `JtiStore` |
| `config.ts` | Two warnings: `admin_ui.config.oauth_sign_in_incomplete` (only one of `OPERATOR_LOGIN_SECRET` / `OAUTH_FLOW_PUBLIC_URL` set) and `admin_ui.config.login_secret_reused` (login secret equal to the session secret) |
| `web/admin-ui/src/app/login.tsx` | Fixed texts for `?error=access_denied|login_failed|invalid_login`; any other value reads as `invalid_login`; the code itself is never shown |
| `web/admin-ui/src/app/no-access.tsx` | Shows `Platform ID: <uid>` and what to ask an administrator for |

## Acceptance, one by one
| Criterion | Shown by (`oauth-login.test.ts` unless named) |
|---|---|
| `GET /auth/login/:provider` sets the nonce cookie and redirects to oauth-flow with a signed request | › "redirects to oauth-flow with a signed request and sets the nonce cookie" (request verified with the login secret: purpose `login-request`, client `admin-ui`, `nonceHash` = SHA-256 of the cookie value, `returnTo`, 600 s life); cookie attributes test; "new nonce, new request every time"; both providers and any spelling; base URL with a path prefix or trailing slash; `return_to` given twice ignored; `loginReturnTo` unit tests (unsafe values and `/login`, `/auth`, `/api` become `/`, longer names such as `/loginx` are kept) |
| `GET /auth/callback` accepts a valid assertion once, sets the session cookie, redirects to `returnTo` | › "accepts a valid assertion …": 302 to `returnTo`, session cookie HttpOnly / SameSite=Lax / `Path=/` / 43 200 s, signed with the session secret, nonce cookie cleared, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; the session is then a working session (`/api/v1/session`, a guarded API route); Discord; no username; Secure over HTTPS; "each sign-in is its own" |
| Rejects a replayed `jti`, a nonce-cookie mismatch, an expired assertion, another client, an unsafe `returnTo` | › "rejects, sending the visitor to /login?error=invalid_login with no session" (one case per reason: `replayed`, `nonce_mismatch`, `no_nonce_cookie`, expired, `wrong_client`, `bad_return_to` ×N, missing `returnTo`, wrong secret, session secret as the key, a login **request** token presented as an assertion, `wrong_purpose`, `provider_not_enabled`, `bad_subject`, `bad_nonce_hash`, `bad_jti`, no / empty / garbage / repeated / nested `assertion`); each checks the redirect, **no session cookie**, the nonce cookie cleared and, now per request, the reason that was logged. › "a stolen assertion used without the cookie cannot burn it": the right browser can still finish |
| Permission order: operators → `auth_users` roles via `ADMIN_UI_ROLE_PERMISSIONS` → banned none → no row none; read-only lookup | "permissions of a signed-in human" (HTTP) and `permission-resolver.test.ts` (32): operators win and no row is read, even over a `banned` row; default map; configured map; banned (any case); other roles; no roles; no row; roles that are not a list (a string, a number, null, an object, missing); inherited names (`constructor`) are not roles; 60 s cache (59 999 ms cached, 60 000 ms read again); a store error gives no permissions, is logged and **not cached**; operators still served while the store is down; the real `DocumentStoreUserRepo` over a fake store does **one `get` of `auth_users/<id>` and no write of any kind** |
| `/api/v1/session` lists a provider only when `OAUTH_FLOW_PUBLIC_URL` and `OPERATOR_LOGIN_SECRET` are set and the provider is in `ADMIN_UI_LOGIN_PROVIDERS`; the login page shows provider buttons above the token form | › "/api/v1/session lists a provider only when …" (both settings, only some providers, no secret, no URL, neither); `login.test.tsx` (buttons first, then the token form, error texts) |
| A signed-in person without permissions sees the no-access page with their platform ID | `shell.test.tsx` (+2) and the HTTP tests (session says `authenticated: true`, `permissions: []`, module not permitted, API 403 naming the uid) |
| `npx jest src/services/admin-ui/auth`; `npm run test:web` | see Verification |

## Decisions and deviations, to review (BL-032 records them in TA §13)
1. **Every failure goes to `/login?error=<code>`** with a fixed web text, never a JSON page: a provider error is `access_denied` or `login_failed` (anything else reads `login_failed`), every problem with the assertion is `invalid_login`, and only the reason is logged. The nonce cookie is cleared in each case.
2. **`return_to` is normalised on the server too** (`loginReturnTo`): `/login`, `/auth`, `/api` and anything unsafe become `/`, so sign-in cannot loop or land on a JSON route.
3. **The nonce cookie is `Path=/auth`**, so it is sent only to the two sign-in routes.
4. **The nonce is checked before the `jti` is spent**, so someone who holds a copy of an assertion but not the browser's cookie cannot use up the real one.
5. **Fail closed on the user lookup**: during a database outage a signed-in person sees "No access"; the failure is logged (`admin_ui.auth.users_unavailable`, ID and message only) and not cached, so the next request tries again. Operators are not affected (no row is read).
6. **Operators win over a `banned` row** (TA 7.5 lists `ADMIN_UI_OPERATORS` first). A person who must be locked out is removed from the list.
7. **Switching a provider off ends its sessions** at once (the cookie names the provider and is checked against `ADMIN_UI_LOGIN_PROVIDERS` on each request); an `oauth:<p>` session whose ID belongs to another provider is not a session.
8. **Two bounded memories**: the `jti` store (10 000, fails closed) and the permission cache (1000 IDs, expired ones cleared first, then the oldest). Valid assertions are rare, and every person who completes a provider sign-in can add a cache entry, so neither can grow without limit.
9. **Two warnings in `config.ts`** (incomplete sign-in settings; login secret equal to the session secret). The values are never logged.
10. **`Referrer-Policy: no-referrer`** on `/auth/callback`: the assertion is the only credential that is ever in a URL and the page the visitor lands on must not receive it as a referrer.
11. **Existing tests edited, with reason**: two tests in `src/services/admin-ui/__tests__/config.test.ts` that assert `warnings` equals `[]` each set only half of the sign-in pair; the new incomplete-sign-in warning made them fail, so each now sets both halves (`OPERATOR_LOGIN_SECRET`, `OAUTH_FLOW_PUBLIC_URL`). No assertion was weakened. The no-access page text changed (the old second paragraph became the new one); the existing heading and first-paragraph assertions are unchanged.
12. **Purposes on request and assertion** are the BL-030 deviation from TA 7.3; admin-ui imports them from `src/common/security/operator-login.ts`.

## Verification
| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` and `npm run build` | exit 0 |
| New server tests | **140** in 4 suites, all pass: `oauth-login` 99, `permission-resolver` 32, `config.login` 5, `jti-store` 4. `config.test.ts` (22) and `auth.test.ts` (29) pass unchanged apart from the edit in item 11 |
| `npx jest --silent --forceExit src/services/admin-ui` | 14 suites, 376 passed |
| `npm run test:web` | 11 files, **160** passed (146 at the previous commit, measured in a throwaway worktree: +14); `npm run lint:web` clean; `npm run build:web` exit 0 (`web/admin-ui/dist` is git-ignored) |
| Full `npx jest --forceExit` on the final code | exit 0: 579 suites passed (38 skipped of 617), **6993 tests passed** (+140 against the 6853 after BL-030), 317 skipped, 42 todo. No flake this time |
| `npm run lint` | exactly the 4 baseline `no-case-declarations` errors (`src/services/utility/scope-resolver.ts`, `tools/brat/src/test-migration.ts`); none in sprint files |
| Mutation checks, run 1 (89 server mutants over the new and changed auth files, `config.ts` and the service wiring, plus 10 web mutants) | 82 caught (72 server, 10 web), 12 survived, 5 did not compile |
| Mutation checks, run 2 | The 12 survivors were closed with tests or by a code change (below); the 5 non-compiling mutants were redone in a compiling form (6 variants); all 17 mutants caught. 5 more web mutants after the login helper was reshaped: all caught |

**The 12 survivors, and how each ended**: username cleaning (control characters, 64-character cap, raw username) ×3 → new "the name shown for the person … is cleaned" tests; non-string/array/object `assertion` parameter → the reason is now checked per request; cached answer returned by reference → test mutates a *cached* answer; roles as a string / non-list → test with one-letter role names and non-list values; TTL 0 and expired-entry clearing, default bound 1000 → white-box checks of the remembered IDs (the bound on memory is part of the contract); Discord-only session → HTTP test that a Discord sign-in resolves and reads `auth_users`; `deps.jtis ?? new JtiStore()` and `jtis: new JtiStore()` (two copies of the same default, so neither could be observed) → `jtis` is now a required dependency and the default is gone, so leaving it out is a type error.

## Things found on the way
- **The web test runner does not type-check.** After the helper was written, all 160 web tests passed while `npm run build:web` failed with two `noUncheckedIndexedAccess` errors in `login.tsx` (`string | undefined` where `string | null` was needed). Fixed (`known ?? INVALID_LOGIN_MESSAGE`); the build, lint and tests were rerun after the fix. Web changes need `build:web` as well as `test:web`.
- **The reason check in `rejected()` looked at the whole test's log**, so a test with several requests could pass on an earlier request's reason. It now looks only at what the request under test logged (`mark`); this is what exposed the "given twice" case as untested.
- `MaxListenersExceededWarning` (21 SIGTERM/SIGINT/exit listeners) appears when many `AdminUiServer` instances are created in one test file. It also appears for the existing `auth.test.ts`; it is not new and not a leak in the code under test.

## Not shown yet
- A real browser through oauth-flow and a real provider: BL-039 (after BL-042 and BL-037 deploy it and BL-033 registers the redirect URIs).
- `DocumentStoreUserRepo` created from the real `documentStore` resource is exercised end to end only by deployment; the unit test covers the read-only behaviour over a fake store. `auth_users` IDs are `${provider}:${rawId}` (`src/services/auth/enrichment.ts:58`), the form `ADMIN_UI_OPERATORS` uses.
- Secrets needed to turn sign-in on in staging (`OPERATOR_LOGIN_SECRET`, same value in oauth-flow and admin-ui; `ADMIN_UI_SESSION_SECRET`) are BL-035, which waits for the human.
