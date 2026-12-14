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
