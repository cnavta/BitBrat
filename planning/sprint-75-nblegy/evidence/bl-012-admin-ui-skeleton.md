# BL-012 — admin-ui Bit skeleton

**Date**: 2026-12-12 · **Request**: REQ-007 (REQ-008 noted) · **Result**: done

## What was added
| Area | Files |
|---|---|
| Bit registration | `architecture.yaml` entry `admin-ui` (TA 6.1: category platform, profile gateway, kind gateway, exposure platform-only, required `env` and `secrets`); `infrastructure/docker-compose/services/admin-ui.compose.yaml` (standard `Dockerfile.service` + base image, like oauth-flow); `env/local/admin-ui.yaml` |
| Base class | `src/common/base-server.ts`: option `registerRootRoute` (default true); `registerHealth` skips `GET /` when false (D-20) |
| Bit | `src/apps/admin-ui-service.ts` (wiring only; settings read before `super()`; `registerRootRoute: false`; `mcpExposure: platform-only`) |
| Settings | `src/services/admin-ui/config.ts`: required keys named on failure (all at once), blank = unset, URLs validated, optional values default with a collected warning, `redactedSettings` for logs |
| HTTP | `http/errors.ts` (envelope, code-to-status map, handler), `http/api-router.ts` (`/api` no-store headers, `GET /api/v1/session`, module mounting, 404 envelope), `http/static.ts` (TA 6.6) |
| Modules | `modules/module.ts` (`AdminModule`, `AdminModuleDeps`), `modules/tools/index.ts` (module `tools`, routes arrive in BL-015 to BL-018), `auth/principal.ts` (type only; BL-013) |

## Deviations from the plan, and why
1. **`brat bit create` output was only partly kept.** The generator re-serialised the whole `architecture.yaml` (dropped the sprint comments on unrelated entries and changed quoting on others), generated a stale `Dockerfile.admin-ui` and a compose file that does not match how the other Bits build. I reverted `architecture.yaml`, added only the admin-ui entry by text edit, deleted `Dockerfile.admin-ui` (admin-ui uses `Dockerfile.service`; the web build joins the base Dockerfile in BL-020) and rewrote the compose file on the oauth-flow / tool-orchestrator pattern. Follow-up (not fixed): the generator's YAML rewrite and stale templates.
2. **TA 6.1 snippet was invalid YAML**: unquoted `description: ... First module: tool workbench.` contains `: `. Quoted in `architecture.yaml` and corrected in the TA.
3. **New API error code `internal_error` (500)** added to `API_ERROR_CODES` and to the TA table: an unexpected exception needs an envelope and no other code is true for it. The response is generic; the log has the detail.
4. **`TOOL_ORCHESTRATOR_URL` is not redefined in `env/local/admin-ui.yaml`.** Overlays are pooled into one `.env.brat`; `env/local/llm-bot.yaml` already defines it (`http://tool-orchestrator:3030/mcp`) and `reflex.yaml` defines it differently (without `/mcp`). admin-ui accepts either form (BL-014 normalises). BL-034 lists what the staging overlay must hold for this name.
5. The local overlay's `ADMIN_UI_HOST_PORT: 3010` and `LLM_BOT_URL: http://llm-bot:3000` are unverified: local runtime is not used (REQ-007/REQ-008).

## Verification
| Check | Result |
|---|---|
| `npx jest src/apps/admin-ui-service.test.ts src/services/admin-ui` (the backlog's verify command) | 53 passed (service 31, config 22) |
| `src/common/__tests__/base-server-root-route.test.ts` | 4 passed: JSON root by default and with `true`; no root route with `false`; health routes unaffected |
| `npm run brat -- config validate` | "Config valid (validated against documentation/schemas/architecture.v1.json)" |
| Full `npx jest` | 550 suites passed, 38 skipped (same as baseline), 6257 tests passed, 42 todo, 0 failed (baseline: 536 / 38 / 5989) |
| `npm run lint` | exit 1 with exactly the 4 baseline `no-case-declarations` errors, nothing new |
| `npx tsc --noEmit -p .` | clean |

Acceptance mapping: missing key named (config + service tests, one per key); session route 200 with `authenticated: false`, environment, login methods, module list, registered through `AdminModule`; unknown `/api` path 404 envelope and `no-store` on every `/api` response; `GET /` is `index.html` for admin-ui and the existing JSON for a plain Bit; static serving without a build (plain page, Bit starts, API works), with a fixture (headers of TA 6.6, `/tools/compare` falls back, hashed assets immutable, missing file with an extension is 404, no path traversal, reserved prefixes never answered with the application); `/healthz` and `/mcp` answer as for any Bit.

Not deployed (first deploy is BL-042, on staging).

## Defect found later (BL-020, 2026-12-12)
The static serving described above sent `index.html` with `res.sendFile(<absolute path>)`. `send` refuses an absolute path that contains a dot-directory, so `GET /` and every client-side route were **404 when the Bit ran from such a path** (this sprint's worktree is under `.worktrees/`). The fixture tests above live under the OS temp directory and could not show it; running the real Bit against the real web build did. Fixed in BL-020 (`res.sendFile('index.html', { root })`) with a regression test (`evidence/bl-020-web-package.md`).
