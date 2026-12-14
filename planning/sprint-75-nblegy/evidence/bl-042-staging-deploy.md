# BL-042 – first admin-ui deploy to staging (partial, 2026-12-14)

Human deployed admin-ui after adding `ADMIN_UI_SESSION_SECRET` (REQ-011). Read-only checks by me:

- Container `bitbrat-staging-admin-ui-1`: Up ~29 min, healthy, host port **3028** (not 3027; auto-assignment moved it).
- Config log `admin_ui.config_loaded`: environment staging, publicUrl `http://staging.bitbrat.lan:3027` (stale, informational only), no warnings seen in a grep for warn/error.
- Env names present: ADMIN_UI_ENVIRONMENT, _OPERATORS, _PUBLIC_URL, _SESSION_SECRET, LLM_BOT_URL. No OPERATOR_LOGIN_* (sign-in not yet enabled; expected).
- `GET :3028/healthz` 200 ok; `GET /` 200 text/html (SPA); `GET /api/v1/session` 200 unauthenticated, environment `staging`, loginMethods `["token"]`, tools module `permitted:false`.
- `api_tokens`: all 4 rows still `permissions = []` -> `tool:inspect` grant (human's task) not yet done; authenticated API walk (BL-019) blocked on it.

Not yet done: llm-bot `/_debug/mcp` comparison, `tool-args-check.js --verify-logs`, registry `_meta` baseline, R7 observation.
Follow-up: `ADMIN_UI_PUBLIC_URL` in the overlay should read 3028.

## Update 2026-12-14 (REQ-012): grant done, probe run

- `api_tokens`: all 4 rows now `["tool:inspect"]` (read-only query).
- `tool-args-check.js` could NOT run: exit 2, no token (no `.mcp.json` in the worktree; I did not copy a token). Substituted the dev MCP `message_send` (staging, `@BitBrat` counter probe, correlationId cd9d5c76…a611): reply accepted; tool-orchestrator logged `tool.invocation` for `mcp:counter.increment`, status success, 25 ms, inputPreview shows arguments `name` and `delta` were received. The debug-level `toolArgsKeys` line the script greps was not present (debug line not matched), so `--verify-logs` itself is still not run; inputPreview is the evidence of arguments arriving.
- llm-bot for that chat: 42 tools offered, 42 with schema, 0 without. No pre-deploy figure to compare.
- Registry: 289 rows (unchanged from after migration 036); 30 `internal:tool-orchestrator/*` rows. Per-namespace `_meta` baseline comparison (root 288/utility 25/domain 1) not done.
- Still open: llm-bot `/_debug/mcp` comparison, `_meta` baseline, authenticated admin-ui API walk (needs a bearer token; not available to me in the worktree).

## Update 2026-12-14 (REQ-013): `.mcp.json` added

- `tool-args-check.js --context staging --verify-logs`: **PASS**, exit 0. Reply in 7.8 s; correlationId 2132935c-b3d6-4aef-975c-252c60402fcc; logged `mcp:counter.get` `toolArgsKeys ["key","name","scopeType","scopeValue"]`. This closes the "script not run" item above.
- admin-ui `POST /auth/token` with the `.mcp.json` token: **401**. admin-ui log: `auth.token_not_found` (hash prefix 1feee4fd). That hash matches none of the four `api_tokens` rows (prefixes 633353, 383613, 2a9f07, a6f2a0), so the dev MCP token is not an `api_tokens` row on staging (chat probes do not need one). Token and cookie were not printed; the temporary body file and cookie jar were deleted.
- Authenticated API walk (BL-019) therefore still needs a real staging `api_tokens` token that holds `tool:inspect`. Creating one is a staging write and was not done.

## Remaining checks and close-out, 2026-12-14 (REQ-028), all read-only

**tools/list with `_meta`** (same probe as BL-001, run inside `bitbrat-staging-tool-orchestrator-1` with the container's own token, never printed; the probe file was copied in, run and removed, and its removal checked):

| Endpoint | BL-001 | now | `bit.*` (BL-001 / now) | other (BL-001 / now) | with `_meta` (BL-001 / now) |
|---|---|---|---|---|---|
| `/mcp` (root) | 288 | 289 | 215 / 215 | 73 / 74 | 0 / 289 |
| `/mcp/utility` | 25 | 25 | 11 / 11 | 14 / 14 | 0 / 25 |
| `/mcp/domain` | 1 | 1 | 0 / 0 | 1 / 1 | 0 / 1 |

Differences explained: every advertised tool now carries `_meta` with its registry ID (BL-010); root has one more non-`bit.*` tool, `tool.advertisement.explain`, added by BL-011 (present in the root name list). The registry grew from 259 to 289 rows by the 30 `internal:tool-orchestrator/*` rows of BL-029; tool-orchestrator's own tools were already on root before (served directly), so the root count moves by the one new tool only. All rows resolve to registry identities in admin-ui's comparison as well (289 of 289).

**llm-bot `GET /_debug/mcp`** (inside the llm-bot container): `tool-orchestrator:utility` connected, 25 tools; `tool-orchestrator:image-gen-mcp` connected, 12; `tool-orchestrator:domain` connected, 1; `tool-orchestrator:creative/image` connected, 1; all `sse`. BL-001 recorded the response shape and the first two server names, not a full list, so "the same servers as BL-001" can only be confirmed for those two; all four match admin-ui's `consumer:llm-bot` preset seen at the first API walk (15:13 UTC).

**R7 observation**: admin-ui registers its 11 `bit.*` tools on its own MCP server (log `mcp_server.tool_registered` for `bit.info`, `bit.health`, ...), but `platform_tool_registry` has **0** rows for admin-ui, while each other Bit, including the platform-only ones such as api-gateway and oauth-flow, has 11 (llm-bot and query-analyzer 14). tool-orchestrator records admin-ui's heartbeats (`bit_lifecycle.heartbeat_recorded`) but logs no registration attempt for it. So R7 is observed: admin-ui's control-plane tools are missing from the registry. The cause was not established (the duplicate-canonical-name rejection R7 names was not tied to admin-ui in the log); this is follow-up F1, and it does not affect the workbench.

## Close-out against the acceptance (deviations stated)
- Deploys: all done by the human (REQ-009, REQ-011, REQ-020, the later redeploys), so the "confirmed at the time" step was the human's own; no deploy was run by me. The standing-approval question for admin-ui-only redeploys was not needed and not answered.
- tool-args-check `--verify-logs`: PASS (REQ-013). `_meta` and counts: above.
- Grant: done by the human on **all four** rows (not only the dev MCP's row, as planned); afterwards the dev MCP's token turned out not to be an `api_tokens` row at all; with the human's approval (REQ-017) I created one row `1cbffb64` (`userId` sprint-75-check, `tool:inspect` only, expires 2026-12-21).
- admin-ui port: not pinned (human decision REQ-010); it moved 3027 → 3028 → 3027 → 3028 across deploys. `GET /` serves the built web application, not the "not built" page, because the web build was ready by the first successful deploy.
- `/healthz` 200, `/api/v1/session` environment `staging`: shown (REQ-011).

BL-042 is done.
