# BL-020 — Web package, application shell, sign-in page and build integration

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done

## What was added
- **`web/admin-ui/`**: an isolated package (own `package.json`, `package-lock.json`, strict `tsconfig.json`, flat ESLint config). React 19.3.1, React Router 8.5.4, TanStack Query 5.108.7, Vite 8.4.2, Vitest 5.1.2, TypeScript 5.9.3, **Zod 4.5.2 (exact; the root resolves 4.5.2)**. `@contracts` points at `src/types/tool-workbench.ts` (it imports only `zod`); `resolve.dedupe: ['zod']` and a `paths` entry make the browser bundle use one Zod copy (the bundle holds one copy: the once-per-copy marker string appears once).
- **App**: `app/shell.tsx` (environment, signed-in principal and method, module navigation from `GET /api/v1/session`, sign-out, skip link, one polite live region), `app/login.tsx` (`/login`: OAuth providers as links to `/auth/login/<provider>?return_to=…`, token form posting to `POST /auth/token`), `app/no-access.tsx`, `app/app.tsx` (routes, module gate, "Page not found"), `lib/api.ts` (typed fetch wrapper: error envelope → `ApiRequestError`, every answer checked against its schema), `lib/return-to.ts` (open-redirect guard), `lib/zod-config.ts`, `modules/tools/routes.tsx` (**a heading only**; the catalog and comparison views are BL-022/BL-023), `styles.css` (custom properties, light and dark).
- **Root integration**: scripts `build:web`, `test:web`, `lint:web`, `install:web`; root ESLint ignores `web/**`; `.gitignore` gains `web/**/dist/`; `.dockerignore` gains `**/node_modules` and `web/**/dist`; `Dockerfile.base` builds the web package after `npm run build` and copies `web/admin-ui/dist` into the runner stage.
- **Deploy tooling** (`tools/brat/src/orchestration/docker/`): `orchestrator.ts` adds `web` to the sync list and the remote cleanup list, passes `--exclude=web/**/node_modules --exclude=web/**/dist` to rsync (right after `-azR`), copies `web` file by file in the scp fallback (scp has no excludes), and prints the excludes in a dry run. `base-cache.ts`: the local base-image cache key now covers `web/` (git tree entry; the no-git fallback skips `node_modules` and `dist`).
- **Defect fixed in BL-012's `http/static.ts`** (found by this item, see below).
- `validate_deliverable.sh` needed no change: BL-003 already runs `npm ci`, `build:web`, `test:web` and `lint:web` once `web/admin-ui/package.json` exists.

## Found and fixed while verifying
1. **`GET /` was a 404 when the Bit ran from a path with a dot-directory** (`static.ts`, BL-012). `res.sendFile(<absolute path>)` is refused by `send` when any segment of the path starts with a dot; this worktree is `…/.worktrees/sprint-75-nblegy/…`. The Jest fixtures live under the OS temp directory, so BL-012's tests could not see it; running the real Bit against the real build did. Confirmed in isolation (absolute path under `.hidden/`: 404; the same file with the `root` option: 200). Fix: `res.sendFile('index.html', { root })`. A regression test uses a fixture below `.admin-ui-hidden-…/`; restoring the old call makes exactly that test fail. A note was added to `bl-012-admin-ui-skeleton.md`.
2. **A CSP message in the browser console on every load.** In headless Chrome the page rendered, but the console showed a Content-Security-Policy note: Zod probes `new Function` to compile schemas, a strict policy (`default-src 'self'`, no `'unsafe-eval'`) reports that caught probe as a violation. `z.config({ jitless: true })` as the first import of `main.tsx` skips the probe (Zod reads the flag when a schema is created). A test checks the flag and that the import is first. After the change Chrome's console has 0 lines.

## Behaviour checked in a real browser
Headless Chrome against the real `AdminUiServer` serving `web/admin-ui/dist` on a loopback port: `/tools` and `/tools/compare?a=root` (no credentials) end on the sign-in page showing "Sign in", environment `local` and the token form (DOM dumped; screenshot read). Console: 0 lines.

## Real Bit against the real build (response table)
| Request | Result |
|---|---|
| `GET /` (Accept html) | 200 `text/html`, `Cache-Control: no-cache`, `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'`, contains `<div id="root">` |
| `GET /tools/compare?a=root`, `GET /login` | 200, the same `index.html` |
| `GET /assets/<hash>.js`, `.css` | 200, `Cache-Control: public, max-age=31536000, immutable` |
| `GET /assets/missing.js` | 404 JSON envelope |
| `GET /api/v1/session` | 200 `{"authenticated":false,…,"environment":"local","loginMethods":["token"],"modules":[{"id":"tools",…,"permitted":false}]}`, `no-store` |
| `POST /tools/compare` | 404 (not the application) |

## Image
`docker build --progress=plain -f Dockerfile.base -t bitbrat-base:sprint75-bl020-check .` → exit 0; build context 1.52 MB (the local `web/admin-ui/node_modules` and `dist` were not sent); the web build step took 5.0 s. `docker run --rm <image> ls -R web/admin-ui/dist` → `index.html`, `assets/index-DBt5JZHR.js`, `assets/index-Lo6Rdksp.css`; the image's `index.html` has the same SHA-256 as the local build (the build is reproducible); `web/` in the runner stage holds only `dist` (no sources, no `node_modules`). The temporary image tag was removed afterwards.

## Dry run against staging (nothing written)
`npm run brat -- bit deploy admin-ui --context staging --dry-run` → exit 0. It lists `web` in the sync ("Would sync 21 path(s) …"), prints "Would leave out of the sync: web/**/node_modules, web/**/dist", and lists `web` in "Would remove … before syncing". Its port assignment for admin-ui is `3020(auto)`, the value BL-034 proposed. Staging read before and after: container names, status and images (hash), 3058 entries under `/opt/bitbrat-staging`, the top-level listing and the image list are **identical**. No residue locally (`.env.brat` and the temporary compose file are not left).

## Tests
- **Web (Vitest, 81 tests in 7 files)**: return-to guard (accepted paths; 14 rejected shapes including `//`, `/\`, a tab-hidden slash, `javascript:`, the login page itself); API wrapper (success, envelope, non-envelope error without echoing the body, schema failure, non-JSON, network failure with fixed text, abort, signal, POST body); shell (environment, principal, modules, no-access cases, redirect to `/login?return_to=…`, failed session read with Retry, sign-out, live region and skip link); login (methods reported are exactly what is shown; the token goes to `POST /auth/token` as JSON and nowhere else; **not in web storage, cookie, address or page**; input cleared; server message for a bad token; unreachable server with fixed text; return to the deep address after sign-in; already signed in; hostile `return_to`); contracts (Zod major equals the root's; the server's own schemas parse here); contrast (every text pair at least 4.5:1 in both themes, focus colour at least 3:1); Zod config.
- **Jest, 15 new**: `base-cache.test.ts` (9: git and no-git paths, rename, untracked and ignored directories), dry-run spec (5: dry-run listing, rsync argument order, remote cleanup, **the real rsync run against a local folder with the arguments the orchestrator built**, scp fallback file by file), admin-ui Bit (1: dot-directory).

## Verification
| Check | Result |
|---|---|
| `npm run build:web && npm run test:web && npm run lint:web` | exit 0 (build 240 modules; 81 tests; lint clean) |
| `npx jest tools/brat/src/orchestration/docker` | 9 suites, 106 passed, 2 skipped (two existing `it.skip` in `orchestrator.sync.spec.ts`) |
| Mutation check, Jest side (14 one-line changes to `orchestrator.ts` and `base-cache.ts`) | 12 caught first run; 1 did not compile and 1 search string did not match: both redone, both caught → **14 of 14 caught** |
| Mutation check, web side (23 one-line changes) | 19 caught; 4 survived. Three are redundant guards in `safeReturnTo` (`//`, `/\` and the origin check each reject every hostile input alone; **removing all three together is caught**, 2 tests fail). One was a weak test of mine (the "already signed in" redirect used `return_to=/tools`, which is where `/` leads anyway): the tests now use deeper addresses and the mutation is caught (2 failing). A deliberately neutral change survived, as it should |
| Web and Jest suites (web + docker + admin-ui Bit, 10 Jest suites, 138 passed, 2 skipped) under 3 parallel workers x 5 runs | 15 runs, 0 failures |
| `npx tsc --noEmit -p .` (via root `npm run build`); `npm run lint` | build exit 0; lint exactly the 4 baseline errors, none under `web/` (root ESLint ignores it) |
| full `npx jest` | 562 suites passed, 38 skipped, 6501 tests passed, 316 skipped, 42 todo, 0 failed, exit 0 (after BL-018: 561 / 6486; +1 suite, +15 tests) |

## Observed, not changed
- **A staging deploy syncs `.secure.local`, not `.secure.staging`.** The dry run lists `.secure.local` in the sync and cleanup lists because `DockerOrchestrator` takes the secure directory from `options.env`, which is not set from `--context` and defaults to `'local'` (lines dating from 2026-07). The GCP key itself is found under `.secure.staging`. So the local credentials directory is copied to `/opt/bitbrat-staging` on every staging deploy. Worth a decision by the human; it is outside this sprint.
- ESLint 9.39.5 prints "no longer supported" on install; the root uses the same major. Left as is.
- The OAuth links point at `/auth/login/<provider>`, which BL-031 adds; until then the session route does not offer a provider, so none is shown.
- The tools module shows a heading only.
