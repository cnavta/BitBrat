# Execution Plan – sprint-73-e6sq95

**Sprint**: Sprint 73: llm-bot Multi-Namespace MCP Connections
**Backlog**: `planning/sprint-73-e6sq95/backlog.yaml` (BL-001 … BL-012)
**Branch**: `feature/sprint-73-e6sq95-sprint-73-llm-bot-multi-namesp` (base `72c75d78`, Release 0.54.0 = `origin/main`)
**Estimated effort**: 10–16 h, including the staging E2E.
**Status**: **Approved rev. 3** (REQ-005 amendment: BL-012, D10, AC 11; rev. 2 approved in REQ-004). Draft REQ-002, consistency review REQ-003. AGENTS.md §2.4 forbids implementation until approval. Approving this plan approves decisions D1–D9 in §3, unless the human changes them.

---

## 1. Objective

llm-bot gets its tools through `McpClientProfile`, which today opens exactly one MCP connection to tool-orchestrator's root `/mcp` endpoint. tool-orchestrator already serves namespace-filtered endpoints at `/mcp/<namespace>` (Sprint 68), but no client uses them.

This sprint lets an operator give llm-bot a **comma-delimited list of namespaces in one environment variable**. llm-bot then opens one MCP connection per namespace (`/mcp/platform`, `/mcp/domain/creative`, …) and merges the tools into its registry, instead of using the root `/mcp` URL. When the variable is unset, behavior does not change.

## 2. Current Code Baseline (verified 2026-12-07 on `72c75d78`)

| Area | Current state | Evidence |
|------|---------------|----------|
| Server-side namespace routes | `POST /mcp` serves all servable tools, capped by `MCP_MAX_TOOLS_LIST` (default 200). `POST /mcp/*namespace` is meant to serve tools whose namespaces match the path as a **prefix** (`/mcp/platform` includes `platform/admin`), with **no tool cap**; paths must match `^[a-z0-9\-\/]+$`, otherwise the answer is 400. **Correction (REQ-005): the namespace route has never served MCP.** Its `handleMcpRequest` calls `handleMcpSseRequest`, which exists nowhere in `src`, so every request answers 500 `MCP request handler not available` (confirmed on staging, `/mcp/platform` and `/mcp/domain`). It also has no `MCP_AUTH_TOKEN` check, unlike root `/mcp`. Fixed in BL-012 (D10). | `src/apps/tool-orchestrator-service.ts:660-745, 1924-1975` |
| Exposed tool names | Every endpoint names a tool `namespaces.join('.') + '.' + canonicalName`, so **the same tool has the same name on every endpoint that serves it**. A tool with `namespaces: ['platform','domain']` is served as `platform.domain.<name>` by both `/mcp/platform` and `/mcp/domain`. | `tool-orchestrator-service.ts:1990-2010` |
| Overlap is the normal case | `assignNamespaces` gives most tools several namespaces (e.g. `platform/admin`, `platform`, `admin`), and the store's `array-prefix-match` matches on `/` segment boundaries. Any two listed namespaces that share a tool (e.g. `platform,admin`) produce overlapping tool sets. | `tool-orchestrator-service/modules/registry/tool-registry.ts:1279-1364`; `src/common/persistence/postgres-store.ts:551-558` |
| Resources and prompts | **Every** endpoint, namespaced or not, also serves all of tool-orchestrator's base-class resources and prompts. N namespace connections therefore register the same resource URIs and prompt ids N times. | `tool-orchestrator-service.ts:2040-2057` |
| Empty namespace | A namespace with zero tools is served with `capabilities.tools` undefined. **Confirmed with the real SDK (REQ-004 log):** `listTools()` on such a server returns `{"tools":[]}`, not `-32601`, so the client sees zero tools and refresh stays `ok: true`. The `-32601` handling stays as a defensive fallback. | `tool-orchestrator-service.ts:1977-1980`; `client-manager.ts:700-706, 728-731` |
| Client connection | `McpClientProfile.connect()` builds **one** `McpServerConfig` (name `tool-orchestrator`) from `TOOL_ORCHESTRATOR_URL` (env → config → `http://tool-orchestrator:3000/mcp`). It retries up to `MCP_GATEWAY_CONNECT_RETRIES` times with exponential backoff and connects sequentially. | `src/common/profiles/mcp-client-profile.ts:63-130` |
| URL normalization bug | `if (!url.endsWith('/mcp')) url += '/mcp'`. A namespaced URL such as `…/mcp/platform` becomes `…/mcp/platform/mcp`, which the orchestrator reads as namespace `platform/mcp`. | `mcp-client-profile.ts:79-81` |
| Single-provider refresh | `refreshTools()` re-lists only the one `providerName`. The Sprint 72 tool-lifecycle refresher (`wireToolListRefresh`) calls it. | `mcp-client-profile.ts:60-62, 169-172`; `src/apps/llm-bot-service.ts:286-295` |
| Multi-server manager | Each failed `connectServer` already schedules its own backoff reconnect (`scheduleReconnect`), and the 5 s reconnect monitor retries any configured server that is not connected. The monitor is **off under Jest** unless `MCP_RECONNECT_MONITOR_MS` is set. `McpClientManager` keys clients, bridges, configs, stats, reconnect timers, notification debounce and `serverTools` **by server name**, so it can already hold several servers. | `src/common/mcp/client-manager.ts:110-130` |
| Tool IDs are not server-qualified | `McpBridge.qualifyToolId` returns `mcp:<toolName>`. Only names starting with `bit.` get `mcp:<server>/<name>`, and namespaced names never do. Two connections that serve the same tool therefore **register the same registry id**. | `src/common/mcp/bridge.ts:24-35` |
| Ownership conflict | `ToolRegistry.registerTool` is last-writer-wins (`Map.set`). `disconnectServer` and `refreshTools` unregister every id in that server's `serverTools` list (and `disconnectServer` does the same for `serverResources` and `serverPrompts`). `connectServer` on an existing client goes through `disconnectServer`. When namespace endpoints overlap, disconnecting or refreshing one server **removes a tool another live server still serves**. The registered tool's `execute` closure is also bound to whichever bridge registered it last, so it can point at a closed client. | `client-manager.ts:511-570, 713-753`; `src/services/llm-bot/tools/registry.ts:27-60` |
| Provider-name coupling | Other than the profile, nothing in llm-bot keys on the server name `tool-orchestrator`. `originServer` is consumed only by tool-gateway's RBAC. `/_debug/mcp` and the `get_bot_status` tool already enumerate **all** servers via `getAllServerStats()`. | grep `originServer`; `llm-bot-service.ts:183-190`; `src/services/llm-bot/tools/internal-tools.ts:17-18` |
| Configuration | The llm-bot env list in `architecture.yaml` has `ENABLE_TOOL_ORCHESTRATOR`, `TOOL_ORCHESTRATOR_URL` and `MCP_GATEWAY_URL`, with no namespace variable. `env/local/llm-bot.yaml` sets `TOOL_ORCHESTRATOR_URL: http://tool-orchestrator:3030/mcp`. `env/staging/` is untracked (`.git/info/exclude`) and resolved at deploy time from the deploying checkout. | `architecture.yaml:835-837`; `env/local/llm-bot.yaml:94-105` |
| Other consumers | `reflex` uses `TOOL_ORCHESTRATOR_URL` as a **base** URL for HTTP tool execution (`src/services/reflex/tool-executor.ts:93-96`), not through `McpClientProfile`. It is out of scope and must not regress. | grep |
| Tests | No unit test exists for `McpClientProfile`. `src/common/mcp/__tests__/client-manager-refresh.test.ts` covers single-server refresh (pattern to extend). | `find src -name '*mcp-client-profile*'` |

## 3. Design Decisions Requiring Approval

| ID | Decision | Why |
|----|----------|-----|
| D1 | **Environment variable `TOOL_ORCHESTRATOR_NAMESPACES`**, a comma-delimited namespace list, e.g. `platform,domain/creative,external`. It is read from env, then from Bit config, like `TOOL_ORCHESTRATOR_URL`. | It sits next to `TOOL_ORCHESTRATOR_URL`, and `McpClientProfile` is a common profile, so a non-llm-bot-specific name lets any future MCP-client Bit reuse it. |
| D2 | **Unset or empty means legacy behavior**: one connection to root `/mcp`, server name `tool-orchestrator`, no other change. | Backward compatible. Local and staging keep working until an operator opts in. |
| D3 | **When set, llm-bot connects only to the listed namespace endpoints, not to root `/mcp`.** | The goal replaces the root URL. Adding root `/mcp` back would re-serve every tool and defeat namespace scoping. |
| D4 | **Parsing**: split on `,`, trim, drop empty entries, strip leading and trailing `/`, lowercase, de-duplicate. Validate each entry against the orchestrator's own rule `^[a-z0-9-]+(/[a-z0-9-]+)*$`. Drop an invalid entry with an `error` log. Collapse an entry covered by a listed ancestor (`platform/admin` when `platform` is listed), with an `info` log, because the orchestrator's prefix matching already includes it. | Fails early with a clear log instead of a 400 at connect time. Collapsing avoids duplicate connections that serve the same tools. |
| D5 | **Fail closed**: if the variable is set but no valid namespace remains, llm-bot opens **no** orchestrator connection, logs `bit.mcp_client.namespaces_invalid` at `error`, and continues with its internal tools only. It does **not** fall back to root `/mcp`. | Namespaces can be a scoping decision. Silently widening to all tools would break the operator's intent. Not crashing keeps llm-bot answering chats. |
| D6 | **URL derivation**: base = `TOOL_ORCHESTRATOR_URL` with any trailing `/` and one trailing `/mcp` removed. Endpoint = `${base}/mcp/${namespace}`. This replaces the `endsWith('/mcp')` append in both modes, which fixes the double-`/mcp` bug for legacy mode too (an already-normalized legacy URL stays identical). Both `http://tool-orchestrator:3030` and `http://tool-orchestrator:3030/mcp` keep working. If `TOOL_ORCHESTRATOR_URL` itself carries a path below `/mcp` (e.g. `…/mcp/platform`), that path is dropped with a `warn` log, so the URL can never nest `/mcp` twice. Today such a URL already breaks (`…/mcp/platform/mcp`). | One normalization path for both modes. The local overlay uses the `/mcp` form; the reflex-style base form also works. |
| D7 | **One server per namespace**, named `tool-orchestrator:<namespace>` (e.g. `tool-orchestrator:domain/creative`). All servers connect **in parallel**, each with its own copy of the existing retry and backoff loop. A namespace that fails after its retries is logged, and the others stay connected (partial availability); the manager's reconnect monitor keeps retrying it as today. | Per-namespace stats, logs and debug output. A slow or empty namespace doesn't delay the rest. Parallel connects keep startup time flat as namespaces are added. |
| D8 | **Shared ownership in `McpClientManager`, for tools, resources and prompts**: the manager tracks the set of servers that list each tool id, resource URI and prompt id. Every path that changes a server's list updates it: `discoverTools`/`discoverResources`/`discoverPrompts` (initial and `list_changed`), `refreshTools`, `disconnectServer` (including the restart inside `connectServer`) and the external-target-denied cleanup. When more than one connected server serves the same item, unregistering it on behalf of one server (disconnect, refresh removal) **keeps** the tool and re-registers it from a remaining owner's bridge. An item leaves the registry only when no connected server serves it. | Overlapping namespaces are the normal case (§2), and resources and prompts overlap on every namespace connection. Without this, a refresh or reconnect of one namespace silently deletes tools that another namespace still serves, or leaves an `execute` bound to a closed client. The fix lives in the manager, so tool-gateway and tool-orchestrator get it too. Single-server behavior does not change. |
| D10 | **(REQ-005) Fix tool-orchestrator's namespace endpoints**: serve `/mcp/<namespace>` through the same SDK path as root `/mcp` (`createMcpHandler` + `toNodeHandler`, stateless, a namespace-filtered server per request) and apply the same `MCP_AUTH_TOKEN` check. Tool naming, prefix filtering and the 400 path check stay as they are. | Without it no namespace connection can succeed. Serving tools without the token check that root `/mcp` enforces would open tool execution to anyone on the network. |
| D9 | **Aggregate refresh**: `refreshTools()` refreshes every configured provider in parallel. It keeps the existing result shape (`ok`, `total`, `added`, `removed`, `error`). `ok` is true only if every provider refreshed, `total` counts distinct registered provider tools, and a new optional `servers` field gives per-server results. On a provider failure, that provider keeps its previous list (the existing per-server behavior). A namespace server that reports no tools capability (`-32601`, empty namespace) counts as a successful refresh with zero tools and a `warn`, so one empty namespace does not make every refresh report `ok: false`. | The Sprint 72 lifecycle refresher keeps working unchanged. Operators see which namespace failed. |

**Not changed**: tool-orchestrator route paths and tool naming (only the namespace route's request handling and auth change, D10), the tool-gateway path (`ENABLE_TOOL_ORCHESTRATOR=false` ignores the new variable with one `warn` log), reflex, tool execution and RBAC.

## 4. Scope

### In scope

- A pure helper module that parses and validates namespaces and builds endpoint URLs (D4, D6).
- `McpClientProfile`: multi-namespace connect (D1–D3, D5, D7), fixed URL normalization (D6), aggregate `refreshTools` (D9), and a `providers` list on the capability for diagnostics.
- `McpClientManager`: shared tool ownership across servers (D8).
- Configuration: `TOOL_ORCHESTRATOR_NAMESPACES` in `architecture.yaml` (llm-bot env list) and a documented, commented-out entry in `env/local/llm-bot.yaml`.
- Tests: unit tests for the helper, profile and manager ownership, and a real-SDK test where one client manager connects to two namespace endpoints of a real HTTP MCP server.
- Documentation: `documentation/services/llm-bot.md`, `documentation/reference/environment-variables.md` (if it lists llm-bot tool variables), and the MCP client section of `documentation/architecture/bit-model-technical-architecture.md`.
- Staging E2E validation with the variable set (§7).

- (REQ-005) tool-orchestrator: a working request handler and `MCP_AUTH_TOKEN` auth on `/mcp/<namespace>` (D10), with a real-SDK test against the orchestrator's routes.

### Out of scope

- Other tool-orchestrator changes (a per-endpoint tool cap, new routes or naming).
- reflex and tool-gateway client behavior.
- Per-namespace auth tokens, RBAC or per-namespace URLs on different hosts.
- Choosing namespaces for staging or production. The human sets the value; this sprint only validates with one chosen for the test.
- Dynamic namespace changes at runtime. A changed value takes effect on restart or redeploy.

## 5. Deliverables

| # | Deliverable | Backlog |
|---|-------------|---------|
| 1 | `src/common/mcp/namespace-endpoints.ts` (parse, validate, collapse, URL build) with unit tests | BL-002 |
| 2 | `McpClientManager` shared tool ownership with unit tests | BL-003 |
| 3 | `McpClientProfile` multi-namespace connect, normalization fix and aggregate refresh, with the first profile unit tests | BL-004, BL-005 |
| 4 | Real-SDK multi-endpoint test | BL-006 |
| 5 | `architecture.yaml` and `env/local/llm-bot.yaml` entries | BL-007 |
| 6 | Documentation updates | BL-008 |
| 7 | `validate_deliverable.sh` (build, lint on touched files, targeted and full tests) | BL-009 |
| 8 | Staging E2E evidence | BL-010 |
| 9 | `verification-report.md`, `retro.md`, `key-learnings.md`, completion push | BL-011 |
| 10 | tool-orchestrator namespace endpoints serve MCP with auth (D10), with a real-SDK test | BL-012 |

## 6. Acceptance Criteria

1. With `TOOL_ORCHESTRATOR_NAMESPACES` unset or empty, llm-bot opens one connection named `tool-orchestrator` to the same URL as before. This is proven by a unit test that compares URL and name with the current behavior.
2. With `TOOL_ORCHESTRATOR_NAMESPACES=platform, Domain/Creative ,,platform/admin`, llm-bot opens exactly two connections: `…/mcp/platform` and `…/mcp/domain/creative`. `platform/admin` is collapsed into `platform`, and the empty entry is dropped.
3. `TOOL_ORCHESTRATOR_URL` values `http://h:3030`, `http://h:3030/`, `http://h:3030/mcp` and `http://h:3030/mcp/` all produce `http://h:3030/mcp/<ns>`. `http://h:3030/mcp/platform` drops `/platform` with a `warn`. No URL ever contains `/mcp/…/mcp`.
4. An invalid entry such as `bad ns!` is dropped with an `error` log. If every entry is invalid, no orchestrator connection is opened, the error log names the variable, and llm-bot still starts.
5. When one namespace endpoint fails, the other namespaces' tools are registered and usable, and the failed server stays configured in the manager, so the reconnect monitor and backoff retry it (unit test sets `MCP_RECONNECT_MONITOR_MS` or asserts the scheduled reconnect, since the monitor is off under Jest).
6. When two servers serve the same tool id, disconnecting or refreshing one of them leaves the tool registered and executable through the remaining server. The tool leaves the registry only when no server serves it. The same holds for resource URIs and prompt ids on disconnect.
6a. A namespace that matches no tools connects, logs a `warn`, registers zero tools, and does not make `refreshTools()` report `ok: false`.
7. `refreshTools()` refreshes every namespace connection and returns per-server results. The Sprint 72 lifecycle refresher works without changes.
8. `ENABLE_TOOL_ORCHESTRATOR=false` ignores the variable with a single `warn` log and uses `MCP_GATEWAY_URL` as today.
9. `npm run build` is clean. The targeted tests and the full Jest suite pass, apart from failures that already exist on the base commit, which are listed with evidence.
10. On staging, with the variable set to at least two namespaces, llm-bot logs one `gateway_connected` per namespace. `/_debug/mcp` lists each `tool-orchestrator:<ns>` server as connected. The tool registry holds only tools from those namespaces. An `@BitBrat` chat that needs a tool from a listed namespace succeeds, and that tool call arrives at tool-orchestrator with its arguments.
11. (REQ-005) tool-orchestrator `POST /mcp/<namespace>` completes an MCP `initialize`, `tools/list` and `tools/call` with a real SDK client and returns only tools under that namespace prefix. Without the right token it answers 401 whenever `MCP_AUTH_TOKEN` is set. An invalid path still answers 400.

## 7. Testing and Validation Strategy

- **Unit (Jest)**: the helper (parsing table, URL table, collapse, invalid input); the profile with a stub manager (legacy, multi-namespace, partial failure, fail closed, gateway mode, aggregate refresh); the manager's ownership logic with fake clients and bridges (tool overlap on disconnect, on refresh removal and on `list_changed` re-discovery, re-pointing `execute`, last owner removal, shared resources and prompts on disconnect).
- **Real SDK**: an Express app on an ephemeral port mounts Streamable HTTP MCP endpoints `/mcp/alpha` and `/mcp/beta` (one overlapping tool, one shared resource) and `/mcp/empty` (a server with no tools, built like tool-orchestrator's). It confirms what `listTools()` returns for the empty server. A real `McpClientManager` connects to both through the profile and checks the registry contents, the overlap survival after disconnecting one server, and a tool call through the survivor. This follows the Sprint 71/72 practice of using the real SDK instead of mocks for protocol paths.
- **Build and suite**: `validate_deliverable.sh` runs `npm run build`, ESLint on touched files, the targeted tests, then the full `npx jest`. After the full run, check `git status` for agent-dev residue and restore `.brat/ephemeral-contexts.yaml` (known suite side effect).
- **Staging E2E (target: staging, per the human's standing direction)**. This writes to shared staging, so the exact steps are confirmed with the human first:
  1. Pick namespaces that exist on staging using a read-only query of `tool_registry` namespaces.
  2. Add `TOOL_ORCHESTRATOR_NAMESPACES` to the untracked `env/staging/llm-bot.yaml` overlay in the checkout that runs the deploy. The deploy pools all overlays into a shared `.env.brat`, but only `McpClientProfile` reads this variable.
  3. Deploy with the user's standard `npm run brat -- bit deploy --all --loki --context staging`. Use the known safeguards: copied `.secure.staging` files, no SSH multiplexing, an SSH retry wrapper, and a background run with a stall alarm.
  4. Check llm-bot logs, `/_debug/mcp`, the registry tool list against the namespaces, an `@BitBrat` chat check, and tool-orchestrator `toolArgsKeys` for the tool call.
  5. Decide with the human whether the variable stays set on staging or is reverted.
- agent-dev is **not** used (standing direction: agent-dev is unreliable, and staging is the default target).

## 8. Deployment Approach

There are no new services, topics or migrations. The change ships in the llm-bot image through the normal `architecture.yaml`-driven build. The variable is declared under `services.llm-bot.env` in `architecture.yaml`. Rollout is opt-in per environment through overlays. Without the variable, a deployed llm-bot behaves exactly as before.

## 9. Completion Handoff and PR Policy

- Push behavior: commit locally per backlog item. Push the verified branch **once** at completion handoff (AGENTS.md §2.8). No intermediate pushes.
- PR desired: yes. **The human opens the PR** (standing direction); the LLM does not create or modify PRs.
- Timing: after verification, at completion handoff.

## 10. Release Decision

- Release guidance defined: no. Any release (`npm run release -- <bump>`) is a separate human decision and is not part of sprint completion.

## 11. Dependencies

- A reachable staging host with the deploy prerequisites: gcloud auth for the pre-deploy hook, and `.secure.staging` copied into the worktree.
- Staging tools must have namespaces assigned. Sprint 68 `assignNamespaces` does this; it is checked read-only in BL-010 step 1.
- Human confirmation before any staging write (BL-010).

## 12. Risks

| Risk | Mitigation |
|------|------------|
| Namespace endpoints have **no tool cap**, so the union of several namespaces can exceed what the root endpoint (cap 200, staging 1000) served, or what the LLM provider accepts. | Log the total registered tool count after connect at `info`. Document the trade-off. Adding a cap stays out of scope unless the human adds it. |
| The namespace endpoints were never exercised in production (REQ-005), so other latent defects may surface on staging. | BL-012 tests the orchestrator routes with a real SDK client before the staging run; BL-010 checks each namespace's tool list against `tool_registry`. |
| Overlapping tool ids across namespaces (D8). | The manager ownership change has dedicated unit and real-SDK tests. |
| A typo in a namespace yields an empty endpoint (valid syntax, zero tools, `listTools` likely fails with `-32601`). | Treat both an empty list and `-32601` as zero tools: log `warn`, keep the connection, count refresh as ok (D9, AC 6a). |
| A staging `--all` deploy recreates the whole stack (~9 min, known SSH fragility). | Use the documented safeguards. Run the deploy only after human confirmation. |

## 13. Definition of Done

The project-wide DoD (AGENTS.md §3) applies without overrides: code quality, tests, deployment artifacts (`architecture.yaml`), documentation, and traceability from every backlog item to commits, evidence and request-log turns.
