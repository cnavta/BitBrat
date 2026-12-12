# BL-021 — Inquiry URL state and typed API errors in the web application

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
- **`web/admin-ui/src/lib/inquiry.ts`**: the URL codec for an inquiry (TA §4.8). Reading goes through the contract's own `inquirySchema` (one key at a time, in the contract's `INQUIRY_URL_KEYS` order); writing uses the same list. Functions: `parseInquiry(search)`, `inquirySearch(inquiry, env)`, `inquiryLink(path, inquiry, env)`, `inquiryApiPath(path, inquiry, env, { refresh?, keys? })`.
  - **`env` is mandatory** for every writer (an empty one throws) and is always written first, whatever the inquiry carries; so every generated link and API address carries it.
  - **`refresh` is never in a link**: the link writers ignore `inquiry.refresh`; `parseInquiry` does not read it from an address either (a pasted link must not bypass caches on every visit); only `inquiryApiPath(..., { refresh: true })` writes `refresh=1`.
  - A value the contract rejects is dropped and its key listed in `rejected` (one bad parameter in a shared link does not blank the page); an empty value counts as absent; the first of a repeated parameter wins; unknown parameters are ignored. A flag that is off (`diff: false`) is left out of a link (the default), so `{diff:false}` reads back as `{}`.
  - `keys` limits what an API address carries to what the receiving route reads (the server's routes use `.pick`, so extra keys would be ignored, but the client says only what the route needs).
- **`web/admin-ui/src/lib/api.ts`**: typed errors. `UnauthenticatedError`, `ForbiddenError`, `EnvironmentMismatchError` (adds `serverEnvironment`, read from the envelope's `details.environment` that the server sends), `CatalogUnavailableError` and `UpstreamUnavailableError` (add `registryCode`, from `details.code`). All extend `ApiRequestError`, so the existing `instanceof ApiRequestError` uses in the shell and sign-in page are unchanged; `envelopeError()` chooses the class; every other envelope code (`invalid_request`, `not_found`, `internal_error`) stays a plain `ApiRequestError`, and `network` / `invalid_response` are unchanged.
- **Scans** (`src/test/sources.ts` reads every file under `src` and `index.html`):
  - `no-web-storage.test.ts`: no `localStorage`, `sessionStorage` or `indexedDB` anywhere. Two test files may mention storage to prove nothing was stored (`test/setup.ts` empties the stores; `app/login.test.tsx` reads their length); the four allowed lines are listed in full, so any other line fails, and a second test fails if an allowed line no longer exists.
  - `shared-contracts.test.ts`: none of the 62 names exported by `src/types/tool-workbench.ts` (read from the file itself) nor `EndpointRef` / `ConfigRef` / `SelectionRef` is declared again (`const|let|var|type|interface|class|enum|function`) under `src`; no import, re-export or dynamic import names `tool-workbench` or `src/types|common|services` directly, and no relative import leaves the package; the import scanner has its own fixture test and must find more than 50 imports in the real sources.
- **`app/deep-link.test.tsx`**: a visitor who is not signed in opens a deep link (comparison with all nine parameters; catalogue with a filter; an address with a `#fragment`), lands on exactly `/login?return_to=<encoded path and query>`, signs in with a token through the real `POST /auth/token` path of the test server, and ends on the identical address.
- The existing tests are untouched. `inquiry.ts` is not imported by a component yet (BL-022 / BL-023 use it), so the production bundle is unchanged (still 240 modules).

## Results (counts taken from the runs)
| Check | Result |
|---|---|
| `npm run test:web` | 11 files, **146 tests** pass (was 81: inquiry 36, api 27 (+18), no-web-storage 3, shared-contracts 4, deep-link 4) |
| `npm run lint:web`, `npm run build:web` (typecheck + build) | exit 0, exit 0 |
| Mutations, first pass | 50 mutations of `inquiry.ts`, `api.ts`, `return-to.ts`, `index.html`, `setup.ts`, `login.test.tsx`, `session.ts`: **49 caught, 1 survived** |
| The survivor | `safeParse(raw === '1' ? true : raw)`: a value of `1` on a text parameter (`q=1`) was never read in a test. Added a test; the mutation and its sibling (`'0'` → `false`) are now caught (2 of 2) |
| Two entries that did not apply | the anchor text for two import-scan mutations was wrong (the first line of `session.ts` is not what I wrote); redone with a valid anchor as four mutations (type import from the contract file, import of `references.ts`, `export *` from the contract file, dynamic import): 4 of 4 caught |
| Loaded runs | 3 parallel sets × 5 = **15 runs** of the web suite, every one 11 files / 146 tests passed |
| Root `npx jest` | 562 suites passed (38 skipped of 600), **6501 tests passed**, 316 skipped, 42 todo, exit 0 (unchanged from BL-020: nothing outside `web/` and planning changed) |
| Root `npm run build` | exit 0 |
| Root `npm run lint` | exactly the 4 baseline errors (`no-case-declarations`, unchanged); `web/` is not linted by the root config |

## Limits stated
- The storage scan looks for the three names; it cannot see an access built from strings (`window['local'+'Storage']`). A spy on `Storage.prototype` (as `login.test.tsx` uses) is not itself flagged.
- The inquiry codec checks the shape of a reference (`root`, `ns:…`, `consumer:llm-bot`, `tool:…`, `adv:…|…`) through the contract's schemas; whether a reference is meaningful (for example a namespace that does not exist) is the server's answer, shown by the views.
- Nothing here ran against a server; the codec and error mapping are exercised by unit tests and the sign-in round trip against a stubbed `fetch`. Live behaviour is BL-019 / BL-022 / BL-023 on staging.
