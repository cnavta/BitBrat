# admin-ui: Administrative Web UI and Read API

admin-ui (Sprint 75) is a Bit that serves an operator web application at `/` and a read-only HTTP API at `/api/v1`. Its first module, `tools`, is the **tool workbench**: search the tool registry, compare what two MCP configurations advertise, inspect one tool, and ask tool-orchestrator why a tool is absent from an endpoint. The browser and the dev MCP `tools.*` tools call the same API, so a person and an agent see the same answer. It writes nothing to the registry. How to use the workbench: [Tool Workbench guide](../guides/tool-workbench.md).

| Property | Value |
|---|---|
| Entry | `src/apps/admin-ui-service.ts` (logic in `src/services/admin-ui/`) |
| Web application | `web/admin-ui` (React 19, Vite, TypeScript strict, React Router, TanStack Query, Zod 4); built into the image (`web/admin-ui/dist`) |
| Shared contracts | `src/types/tool-workbench.ts` (Zod schemas used by the Bit, the web application (`@contracts`) and the dev MCP tools) |
| Profile / kind | `gateway` / `gateway`, category `platform` |
| MCP exposure | `platform-only`: only the `bit.*` control plane. The read API is HTTP, so tool-orchestrator never aggregates it into the chat LLM's tools |
| Host port | `ADMIN_UI_HOST_PORT`, otherwise assigned by PortManager on the first deploy and kept by later ones (see [Deployment](#deployment)) |
| Reads | tool-orchestrator (`/mcp`, `/mcp/<namespace>`, registry tools, `tool.explain`), llm-bot `GET /_debug/mcp`, PostgreSQL `api_tokens` and `auth_users` (read only) |

---

## Routes

| Route | Auth | Purpose |
|---|---|---|
| `GET /` and every other non-API path | none | The web application (`index.html` for client routes such as `/tools/catalog`) |
| `GET /healthz`, `/readyz`, `/livez` | none | Base Bit health |
| `POST /auth/token` | none | Body `{"token":"<api token>"}` (`Content-Type: application/json`). Valid token: 200 `{authenticated:true, uid}` and a `bb_admin_session` cookie |
| `POST /auth/logout` | none | Clears the cookie |
| `GET /auth/login/:provider` | none | OAuth sign-in start (`twitch`, `discord`); 302 to oauth-flow. Only when OAuth sign-in is on |
| `GET /auth/callback` | none | OAuth sign-in end: verifies the signed assertion from oauth-flow, sets the cookie, 302 to the page the user came from |
| `GET /api/v1/session` | optional | Who is signed in, permissions, environment, sign-in methods, modules (`sessionSchema`) |
| `GET /api/v1/tools/catalog` | `tool:inspect` | Registry search (`q`, `ns`, `source`, `status`, paging); with `a`/`b`, also the advertised names that match `q` |
| `GET /api/v1/tools/configurations` | `tool:inspect` | The presets (`Root`, `llm-bot as deployed`) and the registry's namespace paths |
| `GET /api/v1/tools/comparison` | `tool:inspect` | Compare configuration `a` with `b` (`diff`, `refresh`) |
| `GET /api/v1/tools/inspection` | `tool:inspect` | One tool or advertisement (`sel`, optional `a`/`b`); a registry tool carries `expectedNamespaces` and `expectedReason` from architecture.yaml `toolNamespaces` (Sprint 381; absent when the mapping is missing or invalid) |
| `GET /api/v1/tools/explanation` | `tool:inspect` | `tool=<registry id>&endpoint=root|ns:<path>`: tool-orchestrator's `tool.explain` |

- Every `/api` and `/auth` answer has `Cache-Control: no-store`.
- Errors use one envelope: `{"error":{"code","message","details"?}}`. Codes: `unauthenticated` (401), `forbidden` (403), `invalid_request` (400), `environment_mismatch` (409), `not_found` (404), `catalog_unavailable` (503), `upstream_unavailable` (503), `internal_error` (500). Messages never carry a host, port, credential or upstream wording.
- Every module route is gated as a tree: 401 without credentials, 403 without the module's permission, before the route is matched, so an anonymous caller cannot probe which routes exist.
- `env=<name>` on a query must equal `ADMIN_UI_ENVIRONMENT`, otherwise 409 `environment_mismatch`. The web application shows "This link is for environment X; you are on Y." and a link that opens the same inquiry on the environment the user is on.
- `refresh=1` bypasses the caches for one request. Flags accept `1`/`0` only; `refresh=true` is a 400.
- Query grammar (shared with the browser URL and the agent tools): [Tool Workbench: references](../guides/tool-workbench.md#reference-grammar).

---

## Sign-in and Permissions

**Who is calling** is resolved per request (`src/services/admin-ui/auth/principal.ts`), in this order:

1. `Authorization: Bearer <api token>`: permissions come from the token's own `api_tokens.permissions` row (the shared `AuthService` api-gateway uses).
2. The `bb_admin_session` cookie (signed with `ADMIN_UI_SESSION_SECRET`, lifetime `ADMIN_UI_SESSION_TTL_HOURS`):
   - method `api-token`: the cookie holds only the token's row ID (SHA-256); permissions are read from that row on each request, so deleting or expiring the token ends the session;
   - method `oauth:twitch` / `oauth:discord`: the cookie holds the platform ID (`twitch:<id>`) and name; permissions come from the permission resolver below.
3. No credentials and `ADMIN_UI_DEV_AUTO_GRANT=true` (local only): `dev:local` with every module permission. A present but invalid `Authorization` header is never replaced by the dev grant.

**Permission resolver** (OAuth sign-ins; cached 60 s per ID, so a revoked grant or a ban applies within a minute):

| Step | Result |
|---|---|
| ID listed in `ADMIN_UI_OPERATORS` | every module permission (bootstrap; no database row needed) |
| `auth_users` row with status `banned` | nothing |
| `auth_users` row | each role mapped through `ADMIN_UI_ROLE_PERMISSIONS` (default `{"admin":["tool:inspect"]}`) |
| no row, not listed | signed in, no permissions (the web application shows the platform ID to send to an operator) |

`auth_users` is only read; admin-ui never creates or changes a row.

**Permissions**

| Permission | Allows | Granted by |
|---|---|---|
| `tool:inspect` | Every `/api/v1/tools/*` read; the dev MCP `tools.*` tools | `api_tokens.permissions` (SQL, as in [api-gateway permissions](./api-gateway.md#permissions)), an `auth_users` role through `ADMIN_UI_ROLE_PERMISSIONS`, or `ADMIN_UI_OPERATORS` |

**OAuth sign-in** is on only when both `OPERATOR_LOGIN_SECRET` and `OAUTH_FLOW_PUBLIC_URL` are set (one alone logs `admin_ui.config.oauth_sign_in_incomplete` and leaves it off; the token form always works):

```
browser → admin-ui GET /auth/login/twitch        signed request (OPERATOR_LOGIN_SECRET), nonce cookie
        → oauth-flow GET /oauth/login/twitch/start      verifies the request, 302 to Twitch (no scopes; Discord: identify)
        → oauth-flow GET /oauth/login/twitch/callback   reads the user's ID and name, drops the provider token
        → admin-ui GET /auth/callback?assertion=…       60-second signed assertion, only to a URL in OPERATOR_LOGIN_CLIENTS
        → session cookie, 302 back to the original page
```

oauth-flow stores no provider token for a sign-in and answers 503 on `/oauth/login/*` until `OPERATOR_LOGIN_SECRET` is set. Use two different secrets for `OPERATOR_LOGIN_SECRET` (shared with oauth-flow) and `ADMIN_UI_SESSION_SECRET` (admin-ui only); reusing one logs `admin_ui.config.login_secret_reused`. The provider redirect URIs to register are `<OPERATOR_LOGIN_REDIRECT_BASE>/oauth/login/<provider>/callback`.

Audit log events: `admin_ui.auth.login`, `admin_ui.auth.denied` (uid, method, route; never a token).

---

## Settings

Read once at startup by `src/services/admin-ui/config.ts`. A missing required key stops startup and is **named** (never its value). Empty strings count as unset. An unusable optional number falls back to its default with a warning. Full entries: [environment variables: admin-ui](../reference/environment-variables.md#admin-ui-sprint-75).

| Name | Required | Default | Purpose |
|---|---|---|---|
| `TOOL_ORCHESTRATOR_URL` | ✅ | — | tool-orchestrator base (with or without `/mcp`) |
| `LLM_BOT_URL` | ✅ | — | llm-bot base, for `GET /_debug/mcp` (`consumer:llm-bot`) |
| `DATABASE_URL` | ✅ | — | `api_tokens`, `auth_users` reads |
| `ADMIN_UI_ENVIRONMENT` | ✅ | — | Environment name checked against `env` (the execution context name) |
| `ADMIN_UI_PUBLIC_URL` | ✅ | — | Browser-facing base URL (absolute http/https); share links and the sign-in callback |
| `MCP_AUTH_TOKEN` | ✅ secret | — | Calls to tool-orchestrator |
| `ADMIN_UI_SESSION_SECRET` | ✅ secret | — | Session cookie signing |
| `OPERATOR_LOGIN_SECRET` | optional secret | unset = OAuth off | Signs the sign-in request, state and assertion (also set on oauth-flow) |
| `OAUTH_FLOW_PUBLIC_URL` | optional | unset = OAuth off | Browser-facing base URL of oauth-flow |
| `ADMIN_UI_LOGIN_PROVIDERS` | optional | `twitch,discord` | Providers offered; unknown names are ignored with a warning |
| `ADMIN_UI_OPERATORS` | optional | empty | Platform IDs (`twitch:<id>`) with every module permission |
| `ADMIN_UI_ROLE_PERMISSIONS` | optional | `{"admin":["tool:inspect"]}` | Role → permissions (JSON); invalid JSON keeps the default with a warning |
| `ADMIN_UI_DEV_AUTO_GRANT` | optional | `false` | **Local only**: anonymous requests act as `dev:local` |
| `ADMIN_UI_SESSION_TTL_HOURS` | optional | `12` (min 1) | Session lifetime |
| `ADMIN_UI_OBSERVE_TIMEOUT_MS` | optional | `10000` (min 1000) | Per-endpoint `tools/list` capture timeout |
| `ADMIN_UI_OBSERVATION_TTL_MS` | optional | `15000` (0 = off) | Observation cache |
| `ADMIN_UI_REGISTRY_TTL_MS` | optional | `15000` (0 = off) | Registry snapshot cache |
| `ADMIN_UI_STATIC_DIR` | optional | `web/admin-ui/dist` | Web application files |

`architecture.yaml` lists only the required keys (every key there is required at startup); optional keys come from env overlays (`env/local/admin-ui.yaml`; staging overlays are untracked). Overlays are pooled into one `.env.brat`, so `TOOL_ORCHESTRATOR_URL` is defined once for the platform (`env/local/llm-bot.yaml`). Startup logs `redactedSettings` (no secret, database URL or operator list).

---

## Deployment

```bash
npm run build:web                                   # web application (also built inside the image)
npm run brat -- bit deploy admin-ui --context staging
```

- The image build runs `npm --prefix web/admin-ui ci && npm --prefix web/admin-ui run build` in the builder stage (`Dockerfile.base`); the staging sync list includes `web` without `node_modules` and `dist`.
- `ADMIN_UI_PUBLIC_URL` must match how operators reach the Bit. Deploys keep the port of the running container (Sprint 384). The port can still change when admin-ui was not running at the time of the deploy; set `ADMIN_UI_HOST_PORT` to rule that out, or check `docker ps` and update `ADMIN_UI_PUBLIC_URL` and `OPERATOR_LOGIN_CLIENTS`. Only share links and the OAuth callback depend on it.
- Staging order: migration 036, tool-orchestrator, oauth-flow, admin-ui, then grant `tool:inspect`.
- Root scripts: `build:web`, `test:web` (Vitest), `lint:web`. Vitest does not type-check: run `build:web` too.

---

## Adding a Module

A module is an `AdminModule` (`src/services/admin-ui/modules/module.ts`):

```typescript
export interface AdminModule {
  id: string;          // API segment: routes mount at /api/v1/<id>
  title: string;       // shown in the navigation
  basePath: string;    // web route, e.g. '/tools'
  permission: string;  // gates every route of the module
  registerRoutes(router: Router, deps: AdminModuleDeps): void;
}
```

1. Add `src/services/admin-ui/modules/<id>/index.ts` exporting the module, and append it to the module array in `src/apps/admin-ui-service.ts` (`[toolsModule]`).
2. Put request/response schemas in a shared contracts file under `src/types/` so the web application validates the same shapes.
3. Add `web/admin-ui/src/modules/<id>/routes.tsx` and mount it in `web/admin-ui/src/app/app.tsx`. `/api/v1/session` lists the module with `permitted` for the signed-in user.
4. Document the permission here and grant it like `tool:inspect`.

Nothing else in the Bit changes: the session, sign-in and permission gate are shared.

---

## Troubleshooting

| Symptom | Cause / check |
|---|---|
| Startup stops with `admin-ui: missing required settings: …` | Named keys are missing from the overlay or `.secure.<env>/.env` |
| 401 on every `/api/v1/tools/*` | No credentials: sign in with a token (`/login`) or send `Authorization: Bearer` |
| 403 | The token's `api_tokens.permissions` lacks `tool:inspect` (the dev MCP `.mcp.json` token is not an `api_tokens` row) |
| 409 `environment_mismatch` | The link's `env` is for another environment |
| No Twitch/Discord buttons | OAuth sign-in is off (see `providerSignIn` in the `admin_ui.config_loaded` startup log, and the warning `admin_ui.config.oauth_sign_in_incomplete`) |
| Share links point at the old port | `ADMIN_UI_PUBLIC_URL` not updated after PortManager moved the port |
| A side shows "Unknown (capture incomplete)" | That endpoint's `tools/list` timed out or failed; see the side's status and Retry |

## Related

- [Tool Workbench guide](../guides/tool-workbench.md)
- [tool-orchestrator MCP endpoints](../guides/tool-orchestrator.md#mcp-endpoints-root-and-namespaces-sprint-73)
- [Dev MCP tool reference: `tools.*`](../guides/mcp-dev-tools-reference.md#tool-workbench)
- [api-gateway permissions](./api-gateway.md#permissions)
