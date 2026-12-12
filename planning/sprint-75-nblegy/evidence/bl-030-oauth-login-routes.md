# BL-030 — oauth-flow operator sign-in routes and provider user identity

**Date**: 2026-12-12 · **Request**: REQ-008 (the latest request; BL-030 is part of the approved backlog, REQ-006) · **Result**: done in code and tests; **not deployed**, not yet seen on a real provider (BL-042 and BL-037 deploy, BL-039 signs in on staging)

## What was added
| Where | Change |
|---|---|
| `src/common/security/operator-login.ts` (new) | The shared contract of the hand-off: purposes `login-request`, `login` (state), `login-assertion`; TTLs 600 s / 600 s / **60 s**; payload types; `nonceHashOf` (SHA-256 hex), `isNonceHash`, `isSafeReturnTo`. admin-ui (BL-031) imports the same file |
| `src/services/oauth/login-routes.ts` (new) | `GET /oauth/login/:provider/start?request=` and `GET /oauth/login/:provider/callback?code&state`; `parseLoginClients`; `DEFAULT_LOGIN_SCOPES` (`twitch: []`, `discord: ['identify']`); `createOperatorLoginRouter` and `mountOperatorLoginRoutes`. The router has no token store at all |
| `src/apps/oauth-service.ts` | The provider registry is built first, sign-in is mounted **before** the legacy Twitch routes and the generic routes, settings come from `cfg` |
| `src/services/oauth/types.ts` | `OAuthProvider.getUserIdentity?(token)` and `ProviderUserIdentity` |
| `providers/twitch-adapter.ts` | `getUserIdentity` (validate endpoint: `user_id`, `login`); `getAuthorizeUrl` uses a provided `scopes` array **as given, including an empty one** (undefined still means the configured or default scopes) |
| `providers/discord-adapter.ts` | `getUserIdentity` (`GET https://discord.com/api/v10/users/@me`, Bearer: `id`, `username`); `getAuthorizeUrl` copies the scopes array before adding `identify` (it used to push into the caller's, and the config's, array) |
| `provider-registry.ts` | `register` throws `reserved_provider_key:login` (any case); exports `RESERVED_LOGIN_SEGMENT` |
| `routes.ts` | The four generic routes answer 400 `{"error":"reserved_identity"}` for identity `login` (any case) before doing anything |
| `src/types/index.ts`, `src/common/config.ts` | `operatorLoginSecret`, `operatorLoginRedirectBase`, `operatorLoginClients` (optional; empty string is unset); `safeConfig` redacts the secret |
| `src/services/twitch-oauth.ts` | **Found on the way**: see "Logging fix" |

## The contract admin-ui (BL-031) must meet
| Token | Signed by | Fields (besides `iat`, `exp`) | Lives |
|---|---|---|---|
| request, sent to `start` as `?request=` | admin-ui | `purpose:'login-request'`, `client`, `nonceHash` (64 lower-case hex), `returnTo` (safe path) | accepted for 600 s |
| state, round trip through the provider | oauth-flow | `purpose:'login'`, `provider`, `client`, `nonceHash`, `returnTo` | 600 s |
| assertion, sent to the client as `?assertion=` | oauth-flow | `purpose:'login-assertion'`, `sub` (`twitch:91960688`), `provider`, `username?`, `client`, `nonceHash`, `returnTo`, `jti` | **60 s** |

- All three use `OPERATOR_LOGIN_SECRET`. admin-ui must check `purpose`, `client`, that `sha256(cookie nonce) == nonceHash`, that `jti` is unused, and that `returnTo` is a safe path. **Browser binding and single use are admin-ui's to enforce**: this router never sees the browser's cookie, it only copies `nonceHash`.
- The client is handed back to its allowlisted URL with exactly one of `?assertion=…` or `?error=access_denied` / `?error=login_failed`.

## Acceptance, one by one
| Criterion | Shown by |
|---|---|
| Routes exist, mounted before the legacy and generic routes; 503 `operator_login_disabled` without the secret | `login-routes.test.ts` › "when sign-in is off" (secret undefined, `''`, `'   '`; both routes; provider never called; no warning logged); `oauth-service.login.test.ts` › "answers 503 … mounted ahead". Mutation: mounting after the generic routes (and removing the first mount) fails 6 tests |
| Start rejects unsigned, expired, unlisted-client requests | › "rejects a request that is": missing, empty, not a token, wrong secret, expired, expiring exactly now, a state token, an assertion token, no purpose, no/non-string client, bad or upper-case nonce hash, no/absolute/protocol-relative/backslash `returnTo`, given twice: 400 `invalid_request`, nothing sent to the provider; unlisted client 403 `client_not_allowed` (including `constructor`, `__proto__`, `toString`) |
| Callback rejects a state that is unsigned, expired or of another purpose | › "rejects a state that is": missing, empty, not a token, the legacy `generateState` format, wrong secret, expired, expiring exactly now, a request token, an assertion token, no purpose, another provider's, no client, bad nonce hash, unsafe `returnTo`: 400 `invalid_state`, **no code exchange**; a state for a client no longer in the allowlist: 403 |
| Callback reads the user's own ID and name; never stores a token; redirects only to the allowlisted URL with a 60-second assertion carrying `sub`, `nonceHash`, `returnTo`, `jti` | `twitch-adapter.login.test.ts` / `discord-adapter.login.test.ts` (endpoint, header, GET, id and name, failure cases, no token in an error message); `login-routes.test.ts` › "reads who signed in": the full payload with `toEqual`, query is only `assertion`, exchange called with the sign-in redirect URI, **a spy token store mounted behind the sign-in routes in the real order is never called**; assertion alive at +59 s, dead at +60 s; `oauth-service.login.test.ts`: full Twitch and Discord flows through `createApp` with the real adapters and a mocked `fetch`, spies on the legacy bot and broadcaster stores and on the v2 store: **no write in any flow**; the provider token, code and state never appear in the redirect or the assertion |
| Scopes: Twitch none, Discord `identify` only; `getAuthorizeUrl` honours an empty array; integration flow unchanged | `twitch-adapter.login.test.ts` (`[]` gives `scope=`, a given array as given, **no argument gives the configured scopes, none configured gives the 12 built-in defaults**); `discord-adapter.login.test.ts` (`identify` only, no `permissions`, the given and configured arrays are not changed, configured `bot` keeps `permissions`); `oauth-service.login.test.ts` (sign-in start has `scope=` empty and `scope=identify`, no `permissions`; the generic `/oauth/twitch/bot/start` still has `chat:read chat:edit`) |
| `ProviderRegistry.register` rejects `login`; generic routes answer 400 for identity `login` | `provider-registry.login.test.ts` (`login`, `LOGIN`, `Login` rejected; `loginx`, `xlogin` accepted); `routes.login-identity.test.ts` (four routes × three spellings: 400, no provider call, store untouched; an ordinary identity still works on all four) |
| Existing oauth-flow suites pass unchanged | No existing test file was edited (`git status` shows none modified). Before the new tests were added: `npx jest src/services/oauth src/apps/oauth-service src/common/config src/common/__tests__/discord-config --forceExit` → 10 suites, 42 passed, 1 skipped (the skip is in `oauth-flow.integration.test.ts` and was there before) |

## Decisions and deviations from the technical architecture, to review (BL-032 records them in TA §13)
1. **`purpose` on the request and on the assertion.** TA 7.3 gives the state a purpose only. The three tokens share one key, and a state token carries every field a request needs, so without a purpose of its own a state could be sent to `start` as a request. Each token now has its own purpose and is rejected for any other.
2. **After a verified state, a failure goes back to the client as `error=…`** (provider error, no code, failed exchange, failed identity read, unusable user ID) rather than a JSON page on oauth-flow. Nothing from the provider's message is passed on or logged. Before a verified state the answer is 400 or 403 JSON and nothing is redirected.
3. **Two 503 codes.** `operator_login_disabled` (no secret). `operator_login_misconfigured` (secret set, but the redirect base or the client list is missing or unusable); a warning names the setting, never a value. Bad entries in `OPERATOR_LOGIN_CLIENTS` are dropped with a warning that gives the position, not the URL.
4. **Discord identity URL is `https://discord.com/api/v10/users/@me`**, versioned like the adapter's token URL, instead of the unversioned path in TA 7.3.
5. **`revokeToken` is called when an adapter has it, and a failure is ignored (TA 7.3 item 6). Neither adapter has it today and I did not add one**: the token is used once and dropped; Twitch's carries no scope and Discord's only `identify`. Adding revoke is a follow-up if wanted.
6. **The provider's user ID must match `[A-Za-z0-9_-]{1,64}`**, so `sub` can never contain a `:` or a space; the username has control characters removed and is cut to 64 characters.
7. **Settings go through `IConfig` / `buildConfig`** (the repo's rule against direct `process.env` in app code), so tests set them with `config` overrides; `OPERATOR_LOGIN_SECRET` is redacted by `safeConfig`.
8. **Sign-in providers are the keys of `DEFAULT_LOGIN_SCOPES`** (`twitch`, `discord`) and the adapter must have `getUserIdentity`; anything else is 404 `unknown_provider`. `DEFAULT_LOGIN_SCOPES` is the one place to change a provider's sign-in scopes.
9. **Twitch's identity is read with a second validate call**: the adapter's own exchange already calls validate, but it keeps only the ID. One extra request per sign-in, kept so the adapter contract (`getUserIdentity`) is the same for both providers.

## Logging fix (found on the way, outside the acceptance list)
`twitch-oauth.ts › exchangeCodeForToken`, which sign-in now also runs through, logged at **debug** level: the whole config, the code, the request body as a string (`client_secret=…&code=…`) and the token object. The logger masks keys named like `secret` or `token`, and long opaque values, but **not** a string such as `params` (checked: `redactSecrets` left `client_secret=SECRETVALUE123&code=…` in clear). The three debug lines now log only the redirect URI, the grant type, and `userId`, `scope`, `expiresIn`. Production runs at `info`, so nothing leaked there; the integration flow had the same lines before this sprint. New `twitch-oauth.logging.test.ts` fails on each of the three old lines (3 mutations, all caught) and checks no secret reaches any logger method.

## Verification
| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | exit 0 |
| New tests (HTTP tests use the repo's loopback client, so they cannot hit that proxy collision) | **165** in 9 suites, all pass: `login-routes` 94, `operator-login` 26, `twitch-adapter.login` 12, `discord-adapter.login` 11, `oauth-service.login` 7, `provider-registry.login` 5, `routes.login-identity` 5, `config.operator-login` 4, `twitch-oauth.logging` 1 |
| Repeat run (5×) of `src/services/oauth src/apps/oauth-service src/common/security src/common/config src/common/__tests__/discord-config` (before the logging fix) | 5/5 exit 0: 19 suites, 229 passed, 1 skipped, each time |
| Mutation checks, run 1 (91 mutations of `login-routes.ts`, `operator-login.ts`, `routes.ts`, `provider-registry.ts`, both adapters, `oauth-service.ts`, `config.ts`) | 78 caught, 3 survived, 10 did not compile |
| Mutation checks, run 2 (12) | the 10 that did not compile redone in a compiling form, survivor 41 again after its test was added, survivors 50 + 54 removed together: 11 caught, 1 survived |
| Survivors | #41 (`clients.set(name, url.toString())` kept the raw text): the test used URLs that were already normal → added "stores the URL in its normalised form"; caught on re-run. #50 and #54 (`isSafeReturnTo`: the `//` check, and the `new URL(...).origin` check): each alone still rejects `//host`, so each is redundant with the other; removed **together** they fail 3 tests. The last survivor (`typeof provider.revokeToken !== 'function'` guard removed): **equivalent**, the call sits in a `try/catch` that swallows the TypeError, behaviour is identical |
| Full `npx jest` | Before the logging fix: exit 0, 574 suites passed. **On the final code, three runs**: run 1 failed 2 tests (`llm-bot-service.test.ts › generated service › health endpoints › /healthz 200`, `socket hang up`; and `performance.test.ts › cache hit performance improvement`, the wall-clock flake already named in BL-029's evidence); both suites passed 3 of 3 when run alone (6 tests each time). The `/healthz` failure is new to my list of flakes; I found no path from this item to it (it builds the llm-bot app, which reads none of the new fields) and it did not recur. That test uses a plain `request(app)`, the pattern `src/common/__tests__/support/loopback-client.ts` documents as colliding with an IDE proxy on loopback ("socket hang up"); that is the likely cause, not something I proved. Run 3: **exit 0, 575 suites passed (38 skipped of 613), 6853 tests passed (+165 against BL-029's 6688), 317 skipped, 42 todo** |
| `npm run lint` | 4 errors, all `no-case-declarations`, in `src/services/utility/scope-resolver.ts` and `tools/brat/src/test-migration.ts`: the same 4 as the baseline; none in a file of this item |
| `npm run build` | exit 0 |
| `npx jest src/services/oauth src/apps/oauth-service` **without `--forceExit`** | does not return: the `createApp` suites leave handles open (`oauth-service.test.ts` does the same at the commit before this item, checked in a throwaway worktree). CI sets `forceExit`; locally pass `--forceExit` |

## Observations for the human (nothing changed for these)
1. **Twitch with an empty `scope=`.** Sign-in asks Twitch for no scopes (H2). I have not seen a real Twitch accept an authorize request with an empty `scope`; the first live check is BL-039. If Twitch refuses, the change is one value in `DEFAULT_LOGIN_SCOPES` and needs a decision on which scope to ask for (for example `openid` with the OIDC claims, or `user:read:email`, which shows an email consent).
2. **To turn sign-in on at staging** (BL-035/BL-042): oauth-flow needs `OPERATOR_LOGIN_SECRET` (the same value admin-ui has), `OPERATOR_LOGIN_REDIRECT_BASE` and `OPERATOR_LOGIN_CLIENTS`, delivered by overlay as TA 10.3 lists; the two provider consoles need the redirect URIs of BL-033. Until the secret is set the routes answer 503, so deploying this change alone adds no sign-in.
3. **`oauth-flow` is `min: 0` on cloud.** Sign-in keeps no server state (request, state and assertion are signed), so scale-to-zero is fine; the single-use `jti` memory lives in admin-ui (`min: 1`).
4. **Browser binding and single use** are in admin-ui (see the contract above). A stolen assertion URL is useless without the nonce cookie and for more than 60 s.
5. **TA §13 rows to add in BL-032**: decisions 1–4 and 6–8 above.

**Correction (2026-12-12, while closing BL-031)**: this file first named BL-037 as the step where a real sign-in is tried. BL-037 deploys the remaining changes; the real Twitch/Discord sign-in, and so the first live check of the empty `scope=`, is BL-039. The two mentions above now say BL-039.
