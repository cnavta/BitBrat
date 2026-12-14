# BL-042 – first admin-ui deploy to staging (partial, 2026-12-14)

Human deployed admin-ui after adding `ADMIN_UI_SESSION_SECRET` (REQ-011). Read-only checks by me:

- Container `bitbrat-staging-admin-ui-1`: Up ~29 min, healthy, host port **3028** (not 3027; auto-assignment moved it).
- Config log `admin_ui.config_loaded`: environment staging, publicUrl `http://staging.bitbrat.lan:3027` (stale, informational only), no warnings seen in a grep for warn/error.
- Env names present: ADMIN_UI_ENVIRONMENT, _OPERATORS, _PUBLIC_URL, _SESSION_SECRET, LLM_BOT_URL. No OPERATOR_LOGIN_* (sign-in not yet enabled; expected).
- `GET :3028/healthz` 200 ok; `GET /` 200 text/html (SPA); `GET /api/v1/session` 200 unauthenticated, environment `staging`, loginMethods `["token"]`, tools module `permitted:false`.
- `api_tokens`: all 4 rows still `permissions = []` -> `tool:inspect` grant (human's task) not yet done; authenticated API walk (BL-019) blocked on it.

Not yet done: llm-bot `/_debug/mcp` comparison, `tool-args-check.js --verify-logs`, registry `_meta` baseline, R7 observation.
Follow-up: `ADMIN_UI_PUBLIC_URL` in the overlay should read 3028.
