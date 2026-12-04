# Execution Plan – sprint-72-5vrcoa

**Sprint**: Sprint 72: Extensibility - External MCP Server Import
**Role**: Lead Implementor
**Source documents**: `planning/sprint-69-jgzfwu/technical-architecture.md` (TA, §3.4, §7, §8, §10.3, §11, App. A–B), `planning/sprint-69-jgzfwu/implementation-plan.md` (IP, "Sprint 72" section, rollout Phase 3), `planning/sprint-70-5nkkqh/` and `planning/sprint-71-ygjyxw/` (verification reports, retros, key learnings, README decisions)
**Backlog**: `planning/sprint-72-5vrcoa/backlog.yaml` (BL-001 … BL-021; BL-010 cancelled)
**Estimated effort**: 61–95 h, with every item in scope (REQ-008). The IP estimate is 24–40 h. The difference comes from six things. The code reality corrections in §2 mean the TA's `discoverAndRegisterTools` and dev MCP publish path don't exist. The security controls in D3, D4, D7, D15 and D16 are needed because the bus is unauthenticated and the gateway's permission model can be bypassed. The fixture MCP server is new. The P1 items D9, D10 and D14 are added. Tool lifecycle events move to InternalEventV2 (D18). The staging E2E is sized from the actual cost in Sprints 70 and 71.
**Status**: **Approved rev. 2** (D1–D19 approved by the human, REQ-008). Rev. 1 is REQ-002. Rev. 2 is REQ-006 and covers the api-gateway and event-router entry path, gateway hardening, and InternalEventV2 for every published event. REQ-008 recorded the human's scope decisions: BL-011/BL-012 promoted to P0, BL-008/BL-009 kept, BL-013 included as P1, the D10 deviation and the D13 deprecation timeline accepted, the human creates PRs, and staging is the E2E target. Implementation started after approval (AGENTS.md §2.4).

---

## 1. Objective

Sprints 70 and 71 made the tool registry follow internal Bits. Bits announce themselves with lifecycle events and heartbeats, and tool-orchestrator discovers, degrades, deprecates and recovers their tools, enforces status at execution, publishes tool lifecycle events and records metrics. Sprint 72 brings **external (third-party, non-Bit) MCP servers** into the same registry through the platform's normal event flow:

1. A client sends an import request through **api-gateway**. The client is the brat CLI (`brat tool import`) or the dev MCP tool (`mcp.import`). The gateway authenticates the connection and stamps the verified principal on the event. It publishes an InternalEventV2 of type `mcp.import.requested.v1` to `internal.ingress.v1`.
2. An **event-router rule** routes the event to tool-orchestrator's import step topic.
3. tool-orchestrator authorizes the principal and validates the request against an explicit security policy. It connects to the server, discovers its tools and applies the optional tool filter. It registers each valid tool under a server-qualified, collision-free name. It answers with an InternalEventV2 of type `mcp.import.completed.v1` or `mcp.import.failed.v1`. That event travels back through the routing slip's egress to the requesting socket and is also published as a notification.
4. Imported tools execute through tool-orchestrator like any other MCP tool, under the Sprint 71 status gate, tool lifecycle events and execution metrics. They survive orchestrator restarts. They are degraded while their server is unreachable. They can be refreshed or removed.

Every event Sprint 72 code publishes is an **InternalEventV2**. That includes the Sprint 71 tool lifecycle events, which move to `internal.tool.*.v2` (D18). The sprint also hardens api-gateway's permission model (D15), on which import authorization depends. The import feature sits behind a feature flag (default off) and is validated end to end on staging. The sprint also delivers the user guide and the Bit-author migration guide that close the Sprint 69 architecture (IP Tasks 7–8).

## 2. Current Code Baseline (verified 2026-12-03, branch base `48028894`, Release 0.53.0)

| Area | Current state | Evidence |
|------|---------------|----------|
| TA's import handler | **`discoverAndRegisterTools` does not exist** anywhere in `src`/`tools`. It appears only in the TA (§6, §7.3). | grep |
| Discovery pipeline | `service_registry` record → `RegistryWatcher` (polls every 5 s) → `McpClientManager.connectServer` → `discoverTools` → tool registry adapter → `ToolRegistry.registerTool`. Bits enter through `internal.mcp.registration.v1` or `BitLifecycleCoordinator.ensureServerRecord`. Records persist across restarts, and the watcher reconnects every active record at boot. | `tool-orchestrator-service.ts:2997-3089`; `src/common/mcp/registry-watcher.ts`; `src/common/mcp/mcp-server-store.ts` |
| `connectServer` outcome | Returns `void` and **never throws**. On failure it schedules endless reconnects, and `discoverTools` swallows errors. Success can only be observed via `getStats()`/`getClient(name)`. | `src/common/mcp/client-manager.ts:175-309, 456-479` |
| Transports | `transport: 'sse'` builds a `StreamableHTTPClientTransport` (the modern MCP HTTP transport, despite the label). **Every other value falls through to stdio**, which spawns `command` with the orchestrator's **full `process.env`**. The SDK transport calls `fetch` without a `redirect` option, so **redirects are followed**; it accepts a custom `opts.fetch`. | `client-manager.ts:238-264`; `@modelcontextprotocol/client` `StreamableHTTPClientTransport` |
| Header/env interpolation | `env` values are interpolated with `${VAR}` against the **orchestrator's own `process.env`**. For HTTP they are sent as request headers. The deploy tooling merges all of `.secure.<env>/.env` into every service, so that environment holds every platform secret. | `client-manager.ts:138-173, 248`; `tools/brat/src/orchestration/docker/environment-resolver.ts:66-71` |
| Tool filter / roles | No `toolFilter` support anywhere. `discoverTools` calls `bridge.translateTool(tool)` without `requiredRoles`, so rows get `rbac.userRoles.required: []`. | `client-manager.ts:456`; `tool-orchestrator-service.ts:2655-2658` |
| Tool identity | Bridge ids are `mcp:<toolName>`, **not server-qualified**. `ToolRegistry.registerTool` rejects any `canonicalName` already used by another row. On an existing id, the adapter only bumps `lastUpdatedAt`: it keeps the old origin and never persists schema changes. An external `search` tool would be silently dropped or merged into another origin's row. | `src/common/mcp/bridge.ts:29-35`; `modules/registry/tool-registry.ts:52-66, 337-342`; `tool-orchestrator-service.ts:2692-2730` |
| Namespaces / exposed names | `assignNamespaces` keyword heuristics run when no namespaces are given. The exposed MCP name is `namespaces.join('.') + '.' + canonicalName`, capped at 128 in `getMcpServer`. | `tool-registry.ts` `assignNamespaces`; `tool-orchestrator-service.ts:1632-1695` |
| Execution | `ToolGateway.execute` switches on `tool.source` (`internal\|mcp\|composition`), then runs RBAC, the Sprint 71 status gate and `executeMcp`, which resolves the client via `sourceMetadata.mcpServer.name`. Metrics record `origin` = that server name. | `modules/gateway/tool-gateway.ts:208-429, 850-988` |
| Sprint 71 interplay | The heartbeat monitor selects `bit_registry` rows only, so external tools are **never degraded**. Coordinator transitions filter on origin == Bit name, and the client map is keyed by name, so an external server **named like a Bit** would take over that Bit's record, client and lifecycle. | `heartbeat-monitor.ts:103-125`; `bit-lifecycle-coordinator.ts:380-385, 467-473, 660-666, 733-738` |
| Self-import guard | `isSelfImport` compares the **name** only. | `tool-orchestrator-service.ts:2773-2777` |
| `tool.import` stub | The MCP tool `tool.import` throws "not yet implemented" and, as an admin tool, is **served to llm-bot first**. | `tool-orchestrator-service.ts:892-928, 1534-1558` |
| Listing / `list_changed` | Listing is not RBAC-filtered. tool-orchestrator **never sends `tools/list_changed`**. llm-bot lists tools only on connect. `MCP_MAX_TOOLS_LIST` defaults to 200 (staging: 1000). | `tool-orchestrator-service.ts:1530-1558`; Sprint 70 FOLLOW-010 |
| Tool lifecycle events | `internal.tool.{registered,updated,deprecated,removed}.v1` are **plain JSON** (`ToolLifecycleEventV1`). The publisher is fail-open and gated by `FF_TOOL_LIFECYCLE_EVENTS`. **No consumer exists in the repo** (topic catalog: "(none yet)"). | `modules/registry/tool-event-publisher.ts`; `src/types/events.ts:564-625`; `documentation/reference/topic-catalog.md:24-27` |
| InternalEventV2 for system events | `type` is an open string union. Precedent for service-originated events: `ingress {source: <service>, connector: 'system'}`, `identity.external {id: 'system', platform: 'bitbrat'}`, `egress {destination: 'internal', connector: 'system'}` (event-stream-analyzer), and `routing {stage: 'meta', slip: [], history: []}` (auth system events). | `src/types/events.ts:7-30, 54-90, 226-249`; `event-stream-analyzer-service.ts:767-800`; `auth-service.ts:118-150` |
| api-gateway ingress | Every frame is published to `internal.ingress.v1` as InternalEventV2. **Plain frames**: the client chooses `type` and `payload`. The gateway sets `identity.external.id` = connection userId, `ingress.source` `api-gateway`, connector `api`, and `egress.destination` = the per-instance reply topic. `correlationId` = frame `metadata.id`. **`event.inject.v2`**: the client supplies most of the event, including `identity`; the connector is allowlisted and the routing slip is reset. | `src/services/api-gateway/ingress.ts:36-123, 144-303` |
| api-gateway auth | A Bearer token is resolved to a uid (sha256 lookup in `api_tokens`). Anonymous WebSocket connections are allowed on local and staging. `?userId=brat-chat:*\|brat-dev-mcp:*` **replaces the identity after auth without a check**. Permissions are then derived from that (possibly overridden) id: `brat-dev-mcp:*`/`dev-tools:*` get `event:inject` automatically; others go through `api_tokens.data->>'uid'` (tokens created by auth store `user_id`, so this lookup does not match them). The token's own `permissions` are fetched by `getToken` and discarded. **Result: any client, even anonymous, can obtain `event:inject`.** | `src/apps/api-gateway.ts:172-231`; `src/services/api-gateway/auth.ts:218-334`; `env/local/api-gateway.yaml:18`; staging overlay |
| api-gateway replies | Consumes the per-instance egress topic and `internal.egress.v1` and forwards to sockets by `identity.external.id`. The frame's `metadata.id` = `correlationId`. The frame payload is the best candidate's text, otherwise `event.payload` when no `candidates` array exists. **Error frames have no `metadata.id`**, and `ApiGatewayClient` drops uncorrelated frames, so rejections surface as timeouts. | `api-gateway.ts:142-170, 263-267`; `egress.ts:27-109`; `api-gateway-client.ts:306-356` |
| event-router | Rules live in `routing_rules` (polled). They are JsonLogic over the event (`type`, `identity.*`, `payload`, `has_role`, …), first match wins by ascending priority, and unmatched events go to the router DLQ. The seeded `initial-contextualization` (priority 100) catches every `initial` event. `brat seed` **upserts every seeded rule**. `create_rule` maps service names to topics. | `src/services/routing/router-engine.ts:44-120`; `src/services/router/rule-loader.ts`; `tools/brat/src/seeding/seed-data-definitions.ts:33-75`; `postgres-seed-writer.ts:185-200`; `src/services/router/rule-mapper.ts` |
| JetStream consumers | Durable push consumers have no deliver policy, which defaults to delivering every retained message. A durable created when a flag is first turned on receives up to 7 days of backlog. | `src/services/message-bus/nats-driver.ts:318-345` |
| Clients | `ApiGatewayClient` (dev MCP) correlates replies by `metadata.id`. `brat chat` resolves the gateway URL through `ContextResolver`. Dev MCP **hard-codes `ws://localhost:3008`** for local/agent-dev and **throws for any other context**. For agent-dev it generates an unregistered random token and relies on the `brat-dev-mcp:` automatic grant. Dev MCP tools live in `tools/brat/src/dev-mcp/` (Zod `ToolDefinition`s registered in `server.ts`). | `tools/brat/src/dev-mcp/api-gateway-client.ts`; `tools/brat/src/business/chat.ts:200-246`; `tools/brat/src/dev-mcp/tools/messaging.ts:179-300` |
| API tokens | auth's `create_api_token` stores `user_id` and **cannot set permissions**. The `api_tokens.permissions` column exists (migration 005). | `src/apps/auth-service.ts:403-470`; `src/services/auth/gateway-token-store.ts:160-180`; `migrations/005_api_tokens_permissions.sql` |
| Bus | Staging NATS `4222` is published without authentication. Anything on the bus can forge any event, including gateway-stamped fields. | `infrastructure/docker-compose/docker-compose.staging.yaml:9-25` |
| Test server | No standalone non-Bit MCP server exists in the repo. Real-SDK tests use `InMemoryTransport.createLinkedPair()` (Sprint 71 LEARN-002). | `tool-orchestrator-service/__tests__/mcp-own-tool-arguments.test.ts` |
| Docs | `planning/sprint-69-jgzfwu/MIGRATION-GUIDE.md` **does not exist**. `documentation/guides/mcp-dev-tools-reference.md` promises a "Read-Only Guarantee" (`:398-405`) that `mcp.import` would break. | docs |
| Build | `npm ci` OK, with the same install-scripts policy warning as Sprint 71. `npx tsc --noEmit` is clean. | REQ-002 baseline run |

## 3. Design Decisions Requiring Approval (deviations from TA/IP)

The TA's import design assumed a helper, a CLI publisher and a dev MCP publish path that don't exist. It didn't consider the Sprint 71 lifecycle rules, the unauthenticated bus or the gateway's permission bypass. The TA and the IP also disagree on the event shape. These decisions adapt the design to the real code and to the human's direction in REQ-006. **Approving this plan approves D1–D19.** Rows marked *rev. 2* changed in REQ-006.

| ID | Decision | Why | TA/IP reference |
|----|----------|-----|-----------------|
| D1 *(rev. 2)* | **Import contract: three InternalEventV2 event types**, all carrying the request's `correlationId`. (1) **`mcp.import.requested.v1`** is sent by the client as a **plain gateway frame** and arrives at tool-orchestrator on the step topic `internal.mcp.import.requested.v1` (D19). Its `payload` is an `McpImportRequestPayloadV1`: `{action:'import'\|'remove' (default import), serverName, transport, url, auth?:{type:'bearer', secretRef}, options:{toolFilter?, requiredRoles?}, client?:{source:'brat-cli'\|'dev-mcp-tool', version?}}`. `command`, `args`, `env`, `headers` and `autoUpdate:true` are **rejected** (D2, D7). (2) **`mcp.import.completed.v1`** has payload `{action, serverName, tools:[{name, exposedName?, status: registered\|updated\|skipped\|removed, reason?}], summary:{registered, updated, skipped, removed}, requestedBy}`. (3) **`mcp.import.failed.v1`** has payload `{action, serverName, error:{code, message}, requestedBy}`. `code` is one of a fixed set: `INVALID_REQUEST, FORBIDDEN, EXPIRED, UNSUPPORTED_TRANSPORT, URL_NOT_ALLOWED, NAME_CONFLICT, SECRET_NOT_FOUND, CONNECTION_FAILED, TIMEOUT, NO_TOOLS_MATCHED, TOO_MANY_TOOLS, NOT_FOUND, NOT_EXTERNAL, INTERNAL_ERROR`. `requestedBy` = `{principal, connectionUserId, clientSource?}` and is **derived from the gateway-stamped principal** (D15), not declared by the client. The outcome event goes back to the requester through the routing slip and is also published as a notification on `internal.mcp.import.{completed,failed}.v1` (D8). Each request gets a new `correlationId`. | The human directed in REQ-006 that every published event be InternalEventV2. This also resolves the TA/IP shape conflict in favour of the TA's content, carried in the platform envelope. Requests are low-volume and never carry secret values (D7), so 7-day retention and snapshot persistence are acceptable. | TA §3.4, §7; IP Tasks 1–2 |
| D2 | **Remote HTTP only.** `transport` is `'streamable-http'`; the TA/Bit label `'sse'` is accepted as an alias for the same client. `'stdio'` stays in the enum (TA) but is **rejected** with `UNSUPPORTED_TRANSPORT`. Legacy HTTP+SSE-only servers aren't supported, and this is documented. | stdio would spawn an arbitrary command inside tool-orchestrator with its full environment (every secret). The existing client's `'sse'` path is already Streamable HTTP. | TA §3.4, §7.1 |
| D3 *(rev. 2)* | **Network policy, deny by default.** `EXTERNAL_MCP_ALLOWED_HOSTS` is a comma list of exact hosts, `*.domain` or `host:port`. Empty means every import is rejected (`URL_NOT_ALLOWED`). Some targets are **always denied, even when allowlisted**: schemes other than `http`/`https`; loopback, link-local/metadata (`169.254.0.0/16`, `fe80::/10`), IPv4-mapped forms of those, and unspecified addresses, checked both as written and after DNS resolution; tool-orchestrator itself; and the URL host of any Bit. **Added in rev. 2**: the external client uses a custom `fetch` that **refuses HTTP redirects**. The address checks run on **every connect** (import, watcher reconnect after restart, probe reconnect), not only at import time. | Anyone who can reach the bus can publish a request, so the policy must hold independently of the gateway. Without the rev. 2 additions, an allowlisted host could redirect to `169.254.169.254` or `tool-orchestrator:3000`, or rebind its DNS after import. | IP risk 3 |
| D4 | **External server names carry a reserved prefix**: `^ext-[a-z0-9][a-z0-9-]{0,40}$`. Re-importing the same name updates it (D9). A name held by a non-external record fails with `NAME_CONFLICT`, and so does tool-orchestrator's own name. | Coordinator transitions and the client map are keyed by origin name. The prefix rules out collisions with current *and future* Bit names. | TA §7 |
| D5 | **Tool identity and exposure.** Rows keep `source: 'mcp'`. Other fields: id `mcp:<server>/<tool>`; `canonicalName` `<server>.<tool>`; `namespaces: ['external']`, set explicitly so the keyword heuristics never run; exposed name `external.<server>.<tool>` (within the 128 cap); `sourceMetadata.mcpServer.name = <server>`, so the status gate, metrics and tool events work unchanged; and a new additive `sourceMetadata.external {correlationId, requestedBy, importedVia, importedAt}`. The import **never adopts or overwrites a row of another origin**: a conflict yields `skipped (CONFLICT)`. | Unqualified ids and global canonical-name uniqueness would otherwise drop or merge external tools silently. The `external.` prefix tells the LLM which tools are third-party. | TA §7.3; App. A.1 |
| D6 | **Per-tool validation and caps.** The name must match `^[A-Za-z0-9_.-]{1,64}$`. `inputSchema` must be a JSON-Schema object of at most 16 KB serialized and must pass tool-orchestrator's serving normalization (`registry-tool-schema.ts`). Descriptions are cut at 1024 characters. Invalid tools are `skipped (INVALID_NAME/INVALID_SCHEMA)`, and the rest still import. `toolFilter` is applied first; filter names the server doesn't offer are reported `skipped (NOT_FOUND)`. Zero remaining tools fails with `NO_TOOLS_MATCHED`. More than `MCP_IMPORT_MAX_TOOLS` (default 25) fails with `TOO_MANY_TOOLS`. | One schema that OpenAI rejects fails **every** llm-bot request (Sprint 71 PART-003). Each tool adds tokens to every request (Sprint 71 FOLLOW-002). | IP Task 6, risk 1 |
| D7 | **Credentials by reference only.** `auth: {type:'bearer', secretRef}` requires `secretRef` to match `^EXTERNAL_MCP_[A-Z0-9_]+$` and to exist in tool-orchestrator's environment (placed in `.secure.<env>/.env`, which reaches every service). Otherwise the import fails with `SECRET_NOT_FOUND`. It is persisted as `env: {Authorization: 'Bearer ${<secretRef>}'}`, which the existing interpolation resolves. Requests carrying `env` or `headers` fail with `INVALID_REQUEST`. Values are never logged or put in events. | A request-supplied header could exfiltrate `${DATABASE_URL}`. Request events are retained 7 days and persisted as snapshots. | TA §3.4 |
| D8 *(rev. 2)* | **Import pipeline in tool-orchestrator**, gated by `ENABLE_EXTERNAL_MCP_IMPORT`. Steps: subscribe to `internal.mcp.import.requested.v1` and ack in `finally` → envelope and payload guard → **expiry** (D17) → **authorization** (D16) → dedupe on `correlationId` → serialize per server name → policy (D2–D7). Next comes an **awaitable** connect-and-discover through a new `McpClientManager` method. It returns the tool list or throws a classified error, starts no reconnect loop on a first-time failure, and is bounded by `MCP_IMPORT_TIMEOUT_MS` (30000). Then the pipeline: persists `service_registry/<server>` (`kind:'external'`, `discoverySource:'internal.mcp.import.requested.v1'`, url, transport, filter, roles, auth reference, `lastImport{correlationId, requestedBy, at, outcome}`); registers rows (D5) with `requiredRoles` → `rbac.userRoles.required`; publishes `tool.registered.v2` (trigger `import`, D18). It then builds the **outcome event** (`mcp.import.completed.v1` or `.failed.v1`: same correlationId, ingress, identity and egress, a `mcp.import.result` annotation with `source/id/createdAt`, payload per D1). The outcome event is published as a notification (fail-open) and sent to the requester with `next()`. **On failure, nothing stays active.** On orchestrator restart, `RegistryWatcher` reconnects external records with the same filter, qualification, validation and D3 checks. The `tool.import` stub is **removed**. | It reuses the persisted-record and watcher pipeline Bits use. `next()` reuses the egress path chat already uses, so the reply reaches the requesting socket with no gateway publish code. The stub never worked, and an import tool must not be offered to the chat LLM. | TA §7.3; IP Task 2 |
| D9 | **Re-import and removal** *(P1)*. Importing an existing external server refreshes it: the record is updated, rows are re-validated, and changed description, schema or roles are persisted (`updated`, plus `tool.updated.v2`). Rows the server no longer offers, or that the new filter excludes, are deleted (`removed`, plus `tool.removed.v2`). `action:'remove'` deletes the server's rows, disconnects the client and marks the record `inactive` with `removedAt`. Removing a non-external server fails with `NOT_EXTERNAL`; an unknown server fails with `NOT_FOUND`. | Shared staging needs a clean way to undo test imports, and owners of external servers change their tools. External rows are owned entirely by the import, and Bit rows are never touched. | TA §3.4; IP scenario 6 |
| D10 | **External server liveness** *(P1)*. A probe (`EXTERNAL_MCP_PROBE_INTERVAL_MS` 60000, `0` disables; `EXTERNAL_MCP_PROBE_FAILURES` 3; 5 s timeout) sends an MCP `ping` to each active external server. After N consecutive failures, the server's `active` tools become `degraded` with `lifecycle.degradedBy:'external.unreachable'` and one `tool.updated.v2` each (trigger `external.unreachable`). The first success restores **exactly those** tools (trigger `external.recovered`) and reconnects if needed. **Deviation** (accepted, REQ-008): IP scenario 6 says "deprecated". | Sprint 71 reserves `deprecated` for graceful stops and admin actions. An unreachable server is like a heartbeat timeout: still served, attempted with a warning, and recovered automatically. Probes are HTTP calls, not bus messages. | IP Task 9 scenario 6; TA §8.1 |
| D11 *(rev. 2)* | **Entry points go through api-gateway** (human direction, REQ-005/REQ-006). This replaces rev. 1's direct NATS `BusClient`. `brat tool import` and dev MCP `mcp.import` share one helper built on the existing `ApiGatewayClient`. The helper sends a **plain frame** `{type:'mcp.import.requested.v1', payload, metadata:{id: correlationId}}`, never `event.inject.v2` (D16 rejects injected requests). It waits for the `completed`/`failed` reply by correlationId (default 60 s), treats a correlated gateway error frame (D15) as a failure, and prints a hint on timeout (flag off, rule missing, or orchestrator down). Both entry points resolve the gateway URL through `ContextResolver`; dev MCP's hard-coded `localhost:3008` is replaced, which also fixes `message.send` on staging. Token: `--token` > `BITBRAT_API_TOKEN` > `.bitbrat.json` > `DEV_MCP_AUTH_TOKEN`/`BITBRAT_AUTH_TOKEN`. `brat tool import <serverName> --url …` follows the TA shape. | It is the platform's designed client ingress. It works on any bus (Pub/Sub, Cloud Run) because the gateway uses the platform publisher. It needs no NATS reachability from the workstation, gives an authenticated principal instead of a self-declared one, and reuses the reply correlation chat already uses. | TA §7.1–7.2, §10.3; IP Tasks 3–5 |
| D12 *(rev. 2)* | **Flags and config.** One manifest flag: `tool.external.import.enabled` (`ENABLE_EXTERNAL_MCP_IMPORT`, default `false`), which gates the import subscription and the probe. These optional tool-orchestrator settings have code defaults and are validated through `tool-lifecycle-config.ts`: `MCP_IMPORT_TIMEOUT_MS` 30000, `MCP_IMPORT_MAX_TOOLS` 25, `MCP_IMPORT_REQUEST_MAX_AGE_MS` 300000, `EXTERNAL_MCP_ALLOWED_HOSTS` (empty), `EXTERNAL_MCP_PROBE_INTERVAL_MS` 60000, `EXTERNAL_MCP_PROBE_FAILURES` 3. There is one optional api-gateway setting: `API_GATEWAY_DEV_AUTO_GRANT` (default `false`, set `true` only in `env/local/api-gateway.yaml`; D15). **None** is listed under `architecture.yaml` `env:`, which a source guard enforces. The import topics and the tool v2 topics are added to `architecture.yaml` `messaging.topics`. **Not flag-gated, by design**: the gateway hardening (D15; a security fix) and the tool-event v1 → v2 switch (D18; it stays under the existing `FF_TOOL_LIFECYCLE_EVENTS`). | Same pattern as Sprints 70/71: listed keys become required and services exit without them. Gating a security fix would leave the bypass open wherever the flag is off. | TA App. B |
| D13 | **Migration guide location.** The Bit-author guide is written as `documentation/guides/tool-lifecycle-migration.md`, linked from the sprint README and the tool-orchestrator guide. It covers enabling lifecycle events and heartbeats, testing them, the tool events v2 topics (D18), moving off `internal.mcp.registration.v1`, and **the deprecation timeline the human decided** (REQ-008): IP Phase 3 conditions, earliest removal 90 days after this sprint merges. `DEPRECATE_MCP_REGISTRATION_V1` itself is not implemented. | Durable guides belong in `documentation/`. The deprecation date is a release and policy decision. | IP Task 8; rollout Phase 3 |
| D14 *(rev. 2)* | **llm-bot sees imported tools without a restart** *(P1; included by human decision, REQ-008)*. llm-bot subscribes to `internal.tool.{registered,updated,removed}.v2` and re-lists tools from tool-orchestrator, debounced (5 s), when lifecycle events are on. | Imported and removed tools otherwise reach llm-bot only when it reconnects (Sprint 70 FOLLOW-010). | IP scenario 5 |
| D15 *(new)* | **api-gateway hardening** (human direction, REQ-006). (a) **Permissions come only from the validated token**: the `permissions` already returned by `getToken` for that token hash, cached with the uid. The uid lookup and the prefix automatic grant are removed. (b) The `?userId=` override still sets the connection's routing and display id (prefixes `brat-chat:`/`brat-dev-mcp:` only). It **never changes the principal or permissions**. (c) Every event the gateway publishes carries a gateway-owned **`ingress.principal`** = `{uid, authenticated, permissions, injected}` (additive optional field on `Ingress`). The gateway always sets it, and client input cannot supply it in either frame path. (d) `event.inject.v2` requires `event:inject` from the token, checks `principal.authenticated` instead of the `'anonymous'` string, and marks `injected: true`. (e) Error frames echo the inbound frame's `metadata.id`, so clients fail fast. (f) `API_GATEWAY_DEV_AUTO_GRANT=true` (local only) restores the old `brat-dev-mcp:`/`dev-tools:` → `event:inject` grant **and never grants `mcp:import`**, which keeps local and agent-dev `event.send` working. Staging and production keep the default `false`. | Today any client, even anonymous, can obtain `event:inject`. Import authorization (D16) is only as strong as the principal the gateway stamps. The rest of the gateway (anonymous chat, display names, reply routing) keeps working. | — (new) |
| D16 *(new)* | **Import authorization in tool-orchestrator.** A request is processed only when `ingress.principal` exists, `authenticated` is true, `injected` is false, and `permissions` includes **`mcp:import`**. Otherwise it fails with `FORBIDDEN`, still replied and notified, and writes nothing. The routing rule (D19) only routes; it doesn't authorize. Permissions are granted per token by an administrator through a documented SQL statement on `api_tokens.permissions`. `create_api_token` is **not** extended, because it is an MCP tool and must not mint import-capable tokens. The trust boundary is unchanged: anything on the unauthenticated bus can forge a principal, as it could forge any event (recorded follow-up). | It authorizes on the gateway-verified token, not on client-controlled identity fields. auth enrichment resolves roles from `identity.external`, which `event.inject.v2` lets the client set (REQ-005). It is testable in Jest independently of routing rules. | — (new) |
| D17 *(new)* | **Request expiry.** Requests whose `ingress.ingressAt` is older than `MCP_IMPORT_REQUEST_MAX_AGE_MS` (default 5 min) fail with `EXPIRED`, are replied and notified, and change nothing. | JetStream durables default to delivering the whole retained backlog. Requests published while the flag was off would otherwise run up to 7 days later when it is turned on. This is in line with the platform rule that messages need an expiry up front. | — (new) |
| D18 *(new)* | **Every event published by Sprint 72 code is InternalEventV2** (human decision, REQ-006). (a) The import events follow D1. (b) Tool lifecycle events move to **`internal.tool.{registered,updated,deprecated,removed}.v2`** with `type: 'tool.<eventType>.v2'`. The Sprint 71 body fields go in `payload` (`eventId, toolId, origin?, trigger`, plus per-type fields). `timestamp` becomes `ingress.ingressAt`. `correlationId` is the cause's, as in Sprint 71: the Bit lifecycle event or the import request. (c) Service-originated envelope convention, implemented once in a shared builder: `ingress {ingressAt, source: <service>, connector: 'system'}`, `identity.external {id: 'system', platform: 'bitbrat'}`, `egress {destination: 'internal', connector: 'system'}`, `routing {stage: 'meta', slip: [], history: []}`. (d) **v1 tool events are no longer published.** They have no consumer in the repo. Their constants, types and JSON schema stay, marked deprecated (never mutated); the `architecture.yaml` and catalog entries are marked deprecated. (e) Every payload is checked by a guard before publish, as in Sprint 71. Bit lifecycle, heartbeat and `mcp.registration` events **stay plain JSON v1** (out of scope, REQ-006). | The human chose "import + tool events". The never-mutate-a-version rule requires new `.v2` topics. Having no consumers makes the switch safe now and cheaper than later. | — (new) |
| D19 *(new)* | **Routing rule.** Rule `mcp-import-request` has `{enabled: true, priority: 5, logic: type == 'mcp.import.requested.v1' AND routing.stage == 'initial', routing: {stage: 'reaction', slip: [{id: 'tool-orchestrator', nextTopic: 'internal.mcp.import.requested.v1', maxAttempts: 1}]}}`. The priority must be lower than every rule that could match the event; this is verified against each environment's rule list (BL-001). It is added to `seed-data-definitions.ts` for new environments. On **staging it is applied as a single-row upsert of this rule only, with human approval**, because `brat seed` would overwrite every seeded rule. The rule skips auth, reflex and query-analysis (no LLM call, no user record created). With the flag off, routed requests wait on the stream and are rejected as `EXPIRED` once stale (D17). | The human directed routing through event-router (REQ-005). One explicit rule keeps routing data-driven and reviewable. | — (new) |

## 4. Scope

### In scope
- Import contracts as InternalEventV2 (D1): type and topic constants, payload types and guards, JSON schema, topic registry, topic catalog
- The flag and settings (D12)
- The import policy (D2–D7, including the D3 redirect and every-connect rules) as a pure, table-tested module
- `McpClientManager`, bridge and adapter support for external servers
- api-gateway hardening (D15), including the `ingress.principal` type
- Import routing rule (D19), seeded and documented
- The import handler in tool-orchestrator (D8, D16, D17), plus removal of the `tool.import` stub
- Tool lifecycle events v2 and the shared service-event builder (D18)
- Re-import refresh and removal (D9, P1); external liveness probe (D10, P1)
- `brat tool import` and dev MCP `mcp.import` over api-gateway (D11), including dev MCP context URL resolution
- A fixture external MCP server for Jest integration tests and the staging E2E
- llm-bot tool-list refresh on tool events v2 (D14, P1)
- User guide, migration guide (D13), updates to the tool-orchestrator guide, dev MCP reference, brat docs, CLAUDE.md dev MCP list, topic catalog and sprint README. Also docs on gateway permissions (D15) and on granting `mcp:import` (D16).
- `validate_deliverable.sh`, staging E2E, closeout artifacts

### Out of scope
- stdio transport, legacy HTTP+SSE servers, auth other than bearer-by-reference, `autoUpdate`
- Importing MCP resources and prompts (tools only)
- Moving Bit lifecycle, heartbeat and `internal.mcp.registration.v1` events to InternalEventV2 (REQ-006)
- Authenticating the message bus (recorded follow-up)
- A brat command for token administration, and permissions on `create_api_token` (recorded follow-up; documented SQL instead)
- Restricting `?userId=` display-name overrides for chat identities. After D15 they no longer confer permissions, but they can still pick a chat identity, which matters for features keyed on auth's user roles (recorded follow-up).
- RBAC-filtered tool listing; tool-orchestrator pushing `tools/list_changed`
- Implementing `DEPRECATE_MCP_REGISTRATION_V1` or removing `internal.mcp.registration.v1`
- Production rollout; an admin HTTP API for imports
- Multi-replica tool-orchestrator (per-server serialization is per process)
- Sprint 70/71 follow-ups not tied to imports

## 5. Deliverables → Backlog Map

| # | Deliverable | Key files | Backlog |
|---|-------------|-----------|---------|
| 0 | Staging read-only baseline; worktree overlay and secure-file copy | `request-log.md`, worktree `env/staging/`, `.secure.staging/` (git-ignored) | BL-001 |
| 1 | Import contracts (InternalEventV2 types, payloads, guards), topics, schema, catalog | `src/types/events.ts`, `documentation/schemas/mcp-import-event.v1.json`, `architecture.yaml`, `documentation/reference/topic-catalog.md` | BL-002 |
| 2 | Flag and settings | `src/common/feature-flags.manifest.json`, `src/common/feature-flags.ts`, `src/common/tool-lifecycle-config.ts`, `env/local/global.yaml` | BL-003 |
| 3 | Tool lifecycle events v2 and shared service-event builder | `src/types/events.ts`, new `src/common/events/service-event.ts`, `modules/registry/tool-event-publisher.ts`, `documentation/schemas/tool-lifecycle-event.v2.json`, `architecture.yaml`, catalog | BL-021 |
| 4 | Import policy module | new `modules/import/import-policy.ts` + tests | BL-004 |
| 5 | Fixture external MCP server | new `tools/fixtures/external-mcp-server/` + tests | BL-005 |
| 6 | MCP client and adapter support for external servers | `src/common/mcp/{client-manager,types,bridge,mcp-server-store,registry-watcher}.ts`, adapter in `tool-orchestrator-service.ts`, `tool-registry-document.ts` | BL-006 |
| 7 | api-gateway hardening | `src/apps/api-gateway.ts`, `src/services/api-gateway/{auth,ingress}.ts`, `src/types/events.ts` (`Ingress.principal`), `env/local/api-gateway.yaml`, tests | BL-019 |
| 8 | Import routing rule | `tools/brat/src/seeding/seed-data-definitions.ts`, router test | BL-020 |
| 9 | Import handler; `tool.import` stub removed | `tool-orchestrator-service.ts`, new `modules/import/mcp-import-handler.ts` + tests | BL-007 |
| 10 | Re-import refresh and removal (P1) | `mcp-import-handler.ts`, tests | BL-008 |
| 11 | External liveness probe (P1) | new `modules/import/external-server-probe.ts`, `tool-status-policy.ts`, tests | BL-009 |
| — | ~~brat `BusClient`~~ | cancelled (REQ-006, replaced by D11 rev. 2) | BL-010 |
| 12 | `brat tool import` and the shared import-request helper | new `tools/brat/src/business/mcp-import-request.ts`, `tools/brat/src/oclif-commands/tool/import.ts` + tests | BL-011 |
| 13 | dev MCP `mcp.import`; dev MCP context URL resolution | new `tools/brat/src/dev-mcp/tools/mcp-import.ts`, `server.ts`, `tools/messaging.ts` + tests | BL-012 |
| 14 | llm-bot refresh on tool events v2 (P1) | `src/apps/llm-bot-service.ts` / `src/common/profiles/mcp-client-profile.ts`, tests | BL-013 |
| 15 | User and reference documentation | new `documentation/guides/external-mcp-import.md`; `tool-orchestrator.md`, `mcp-dev-tools-reference.md`, `documentation/tools/brat.md`, `CLAUDE.md`, `planning/sprint-72-5vrcoa/README.md` | BL-014 |
| 16 | Migration guide | new `documentation/guides/tool-lifecycle-migration.md` | BL-015 |
| 17 | Validation script | `planning/sprint-72-5vrcoa/validate_deliverable.sh` | BL-016 |
| 18 | Staging E2E evidence | `planning/sprint-72-5vrcoa/verification-report.md` | BL-017 |
| 19 | Closeout and handoff | `verification-report.md`, `retro.md`, `key-learnings.md`, `publication.yaml`, manifest | BL-018 |

Module paths are proposals. The implementation may adjust them within the same responsibility split and records any change in the backlog history.

## 6. Execution Order

WIP limit 1. Dependencies are enforced. New items were appended (AGENTS.md §2.3.1), so the **working order is explicit and not numeric**:

**BL-001 → BL-002 → BL-003 → BL-021 → BL-004 → BL-005 → BL-006 → BL-019 → BL-020 → BL-007 → BL-008 → BL-009 → BL-011 → BL-012 → BL-013 → BL-014 → BL-015 → BL-016 → BL-017 → BL-018**

```
BL-001 baseline ───────────────────────────────────────────────────────────────────────────┐
BL-002 contracts ─┬─> BL-021 tool events v2 ──────────────┐                                 │
BL-003 flag ──────┼─> BL-004 policy ──────────────────────┤                                 │
BL-005 fixture ───┴─> BL-006 client/adapter ──────────────┼─> BL-007 handler ─┬─> BL-008 (P1)│
BL-019 gateway hardening ─────────────────────────────────┤                   └─> BL-009 (P1)│
BL-002 ─> BL-020 routing rule ────────────────────────────┘                                 │
BL-019, BL-020 ─> BL-011 brat tool import + helper ─> BL-012 dev MCP mcp.import              │
BL-007, BL-021 ─> BL-013 llm-bot refresh (P1)                                                │
             all impl ─> BL-014 docs ─> BL-015 migration guide ─> BL-016 validate ─> BL-017 staging E2E ─> BL-018 closeout
```

**Planned commits** (one coherent unit each, AGENTS.md §2.5.1): approved planning artifacts → BL-002+BL-003 → BL-021 → BL-004 → BL-005 → BL-006 → BL-019 → BL-020 → BL-007 → BL-008 → BL-009 → BL-011 → BL-012 → BL-013 → BL-014+BL-015 → BL-016 → BL-017 evidence → BL-018. BL-001 produces no code.

## 7. Acceptance Criteria (sprint level)

1. With `ENABLE_EXTERNAL_MCP_IMPORT=true`, the fixture host allowlisted, the D19 rule present and a token holding `mcp:import`, `brat tool import ext-fixture --url <fixture>/mcp` prints a `completed` result within `MCP_IMPORT_TIMEOUT_MS`. Every fixture tool is registered with id `mcp:ext-fixture/<tool>`, exposed name `external.ext-fixture.<tool>`, origin `ext-fixture`, `status: active`, and one `tool.registered.v2` (trigger `import`) each. An InternalEventV2 `mcp.import.completed.v1` notification carries the request's correlationId and a `requestedBy` that names the token's principal. A `service_registry/ext-fixture` record exists with `kind: external` and no secret values.
2. Dev MCP `mcp.import` achieves the same against the staging context with `waitForCompletion: true` and returns the completion summary. With `toolFilter`, only the named tools are registered; the others are reported `skipped (FILTERED)` or `skipped (NOT_FOUND)`.
3. An imported tool executed through tool-orchestrator (MCP or `POST /v1/tools/:tool`) reaches the fixture **with its arguments**, verified by the fixture's received-argument log. A `tool_execution_metrics` row records origin `ext-fixture`. `requiredRoles` are enforced at execution.
4. Rejections return `failed` to the requester and publish the `failed` notification, with the D1 code, and write nothing. **Policy**: stdio, a URL not on the allowlist (and an empty allowlist), loopback, link-local and Bit hosts, a redirect to a denied address, a name without the `ext-` prefix or held by a Bit, literal `env`/`headers`, an unknown `secretRef`, too many tools, a filter that matches nothing, and an invalid schema (that tool skipped, the rest imported). **Authorization**: anonymous, a token without `mcp:import`, a request sent via `event.inject.v2`, or a request published on the bus without a principal → `FORBIDDEN`. **Expiry**: a request older than the max age → `EXPIRED`. A reachable-host-but-dead server fails with `CONNECTION_FAILED` or `TIMEOUT` and leaves no active record and no reconnect loop.
5. Redelivery of the same request (same correlationId) produces no second import. Concurrent requests for one server are serialized. After a tool-orchestrator restart, imported tools are still present and active, reconnected with the same filter. There are no duplicates and 0 rows with origin `tool-orchestrator`.
6. *(P1, BL-008)* Re-import with a narrower filter deletes the excluded tools (`removed`, `tool.removed.v2`) and updates the rest. `action: remove` deletes all of the server's tools and leaves the record `inactive`. Removing a Bit fails with `NOT_EXTERNAL`.
7. *(P1, BL-009)* Stopping the fixture degrades its active tools (`degradedBy: external.unreachable`, one `tool.updated.v2` each) after `failures × interval`. Execution warns and attempts. Restarting the fixture restores exactly those tools. Bits' tools are unaffected.
8. **Gateway hardening** (D15):
   - An anonymous connection with `?userId=brat-dev-mcp:x` has no permissions, and its `event.inject.v2` is denied.
   - A token's permissions are exactly its `api_tokens.permissions`.
   - `ingress.principal` is present on every gateway event and cannot be supplied by the client in either frame path.
   - Gateway error frames carry the inbound `metadata.id`.
   - The local automatic grant works only with `API_GATEWAY_DEV_AUTO_GRANT=true` and never grants `mcp:import`.
   - `brat chat`, anonymous chat and dev MCP `message.send` keep working.
9. **InternalEventV2 everywhere** (D18): every event published by Sprint 72 code (import outcome notifications, the reply to the requester and tool lifecycle events) passes an InternalEventV2 guard. Tool lifecycle events appear on `internal.tool.*.v2` only; nothing is published on `internal.tool.*.v1`.
10. Bits' tools, lifecycle and llm-bot behavior are unchanged. A staging `@BitBrat` chat round trip gets a reply. After BL-013's refresh, the LLM calls an imported tool with an argument that reaches the fixture.
11. The import flag defaults to `false`, and no Sprint 72 setting is a required env key. With the flag off, no import subscription exists and the full test suite passes. Behavior then matches Sprint 71, except for the two unconditional changes in D12.
12. `npm run build`, ESLint on changed files, `brat config validate`, `validate_deliverable.sh` and the full `npx jest` pass. The staging scenarios in §8 pass, with evidence in `verification-report.md`. The guides exist and their links resolve.

## 8. Testing and Validation Strategy

**Unit (Jest; persistence and bus mocked, per CLAUDE.md)**
- Contracts: guards accept or reject every D1 payload variant and the InternalEventV2 envelope. Schemas are valid. Type and topic constants follow the naming rules.
- Tool events v2 (BL-021): the shared builder produces valid InternalEventV2. The publisher emits only v2 topics and types with the D18 envelope and payload. The Sprint 71 behaviors still hold: fail-open, timeout, flag per call, one event per tool, guard before publish.
- `import-policy.test.ts`, table-driven: transports, schemes, allowlist forms, always-deny addresses (literal, IPv4-mapped and resolved via injected `lookup`), Bit-host denial, name rule, secretRef rule, forbidden fields, tool name/schema validation, filter, max tools.
- Client manager: the awaitable connect-and-discover resolves with tools or rejects with a classified error, leaving no reconnect timer after a first-time failure. Redirects are refused. The D3 check runs on reconnect. The filter and roles are applied.
- Adapter: qualified id, canonical name, explicit namespaces, external marker; never overwrites another origin's row; external schema changes persisted.
- Gateway (BL-019): escalation regression tests, using the exact REQ-004 sequences. Also token-derived permissions, principal stamping and unforgeability in both frame paths, error-frame correlation, and the dev automatic-grant flag. Existing gateway and dev MCP tests are updated where they relied on the prefix grant.
- Routing (BL-020): `RouterEngine` with the seeded rules routes an `mcp.import.requested.v1` initial event to `internal.mcp.import.requested.v1` and not into `initial-contextualization`. Chat events still route as before.
- Handler: happy path; every failure code including `FORBIDDEN` and `EXPIRED`; nothing left active on failure; dedupe; per-server serialization (`Promise.all` in both orders); ack in `finally`; outcome event sent with `next()` (step marked OK) and the notification published, fail-open; restart reconnect keeps the filter.
- BL-008: refresh diff, removal, `NOT_EXTERNAL`/`NOT_FOUND`. BL-009: failure threshold, restore exactly those, no overlap, `close()` clears the timer, `0` disables, Bits untouched.
- brat command and dev MCP tool: payload, plain-frame type (never inject), wait outcomes, correlated error frame, timeout hint, URL and token resolution, with an injected `ApiGatewayClient`.
- Source guards: no Sprint 72 setting under `architecture.yaml` `env:`; `tool.import` stub gone; no `env`/`command` path from import requests into the client config; no publish to `internal.tool.*.v1` in `src`.

**In-process integration (real HTTP for the fixture, in-memory bus)**: a chain test runs `IngressManager` (plain frame, principal stamped) → `RouterEngine` with the seeded rule → import handler (fake document store, real `McpClientManager`) → `EgressManager` → client frame resolved by correlationId. It covers import → execute with arguments → re-import → remove → server down → probe degrade → recover.

**Regression**: the full `npx jest`, `npm run build`, ESLint on changed files, `brat config validate`. After a full `npx jest`, check `git status` for agent-dev residue (Sprint 70 FOLLOW-006).

**Staging E2E (BL-017)**: as in Sprints 70/71, validation uses `staging`, not agent-dev (confirmed by the human as the test target, REQ-008). Staging is shared, so the deploy plan is confirmed with the human first, listing each effect (Sprint 71 LEARN-006). Steps:
- Copy the git-ignored `.secure.staging/` files and `env/staging/` into the worktree (Sprint 71 LEARN-005).
- Set `ENABLE_EXTERNAL_MCP_IMPORT` and `EXTERNAL_MCP_ALLOWED_HOSTS=<fixture host>` in the worktree overlay. Leave `API_GATEWAY_DEV_AUTO_GRANT` unset.
- Deploy with `npm run brat -- bit deploy --all --loki --context staging` (this restarts infrastructure).
- Upsert the D19 rule row only.
- Create an E2E API token and grant it `mcp:import` (documented SQL). Revoke it at cleanup.
- Run the fixture as a **temporary container on the staging network** and remove it afterwards.
- Collect evidence with `docker logs --since`, read-only `psql`, and observation of the import and tool v2 subjects.

| # | Scenario | Pass condition |
|---|----------|----------------|
| S1 | `brat tool import ext-fixture --url …` with the E2E token | `completed` reply; rows, names, record and events as in §7.1; no `internal.tool.*.v1` traffic |
| S2 | Execute an imported tool with arguments through tool-orchestrator | Fixture logs the arguments; result returned; metric row with origin `ext-fixture` |
| S3 | Dev MCP `mcp.import` (staging context) for `ext-fixture-2` with `toolFilter` | Gateway resolved via `ContextResolver`; only the named tools registered; others `skipped` |
| S4 | Policy rejections: stdio; host not allowlisted; a Bit host; name `llm-bot`; literal `env` | `failed` with the expected code each; no rows or records written |
| S5 | Authorization: no token (anonymous); token without `mcp:import`; the same request via `event.inject.v2` | `FORBIDDEN` each; nothing written |
| S6 | Gateway hardening: anonymous `?userId=brat-dev-mcp:x` → `event.inject.v2` | Denied (correlated error frame); `brat chat` and a `@BitBrat` round trip still work |
| S7 | Allowlisted host, dead port | `CONNECTION_FAILED`/`TIMEOUT` within the timeout; no active record; no reconnect loop in the logs |
| S8 | Restart tool-orchestrator | External tools still active and reconnected with the same filter; no duplicates; 0 rows with origin `tool-orchestrator` (excluding compositions) |
| S9 | *(P1)* Stop the fixture container, execute, start it again | Tools `degraded (external.unreachable)` after about `3 × 60 s`; execution warns; restart restores them; Bits unaffected |
| S10 | *(P1)* Re-import `ext-fixture` with a narrower filter; `remove` `ext-fixture-2`; `remove` `llm-bot` | Excluded tools deleted (`tool.removed.v2`); record `inactive`; `NOT_EXTERNAL` for the Bit |
| S11 | Chat round trip | `@BitBrat` reply; llm-bot tool count = baseline + imported tools after BL-013's refresh; a prompt that needs the fixture's `echo` argument reaches the fixture; token use recorded |
| S12 | Cleanup | All `ext-*` servers removed; fixture container removed; E2E token revoked; registry tool count back to the BL-001 baseline; rule and flags left as the human directs |
| S13 | Flag off; `EXPIRED` | Covered by unit tests; staging keeps the flag on unless the human directs otherwise |

## 9. Deployment Approach

- No production deployment. Merging does three things on the next deploy of an environment:
  - **(a)** The gateway hardening takes effect. Anonymous or unregistered-token clients lose `event:inject`, and dev MCP `event.send` on staging then needs a token with that permission.
  - **(b)** Tool lifecycle events move from `.v1` to `.v2` topics, which have no consumers.
  - **(c)** The import stays inert: the flag defaults to `false`, and an empty allowlist rejects every import even with the flag on.
- Data changes: the D19 rule row (seeded for new environments; staging via an approved single-row upsert); `mcp:import` grants on chosen tokens (manual, documented); no schema migration. External servers use the existing `service_registry` and `platform_tool_registry` tables with additive fields.
- `architecture.yaml` gains topic entries (import, tool v2), marks the tool v1 topics deprecated, and adds a `topics` block for tool-orchestrator. No required env keys are added.
- Staging overlays live outside git. They are copied from the main checkout into the worktree in BL-001. At closeout, the new flag and allowlist values are copied back to the main checkout only with human approval.
- **Rollback**:
  - Imports: `action: remove`, or set `ENABLE_EXTERNAL_MCP_IMPORT=false` and redeploy.
  - Rule: delete its row.
  - Full feature rollback: the guide documents one SQL statement that marks `kind = 'external'` records inactive and deletes their rows.
  - Gateway hardening and tool events v2: revert the commit and redeploy.

## 10. Completion Handoff and PR Policy

- Push behavior: AGENTS.md default. No intermediate pushes; push once when the work is complete, validated and verified (§2.8).
- PR desired: yes, same as Sprints 70/71.
- PR owner and timing: the human always creates the PR (REQ-008). The human opens it against `main` after the LLM pushes the verified branch. The LLM never opens a PR.

## 11. Release Decision

- Release guidance defined: no. A version bump and the automated release on merge are human decisions. The LLM does not bump the version unless directed.
- Policy reference: CLAUDE.md "Version Management / Automated Releases".

## 12. Dependencies

| Dependency | Needed by | Status |
|------------|-----------|--------|
| Sprint 70/71 lifecycle, status gate, tool events, metrics | All | Merged in `48028894` (Release 0.53.0) |
| Human approval of D1–D19 | BL-002+ | Approved (REQ-008) |
| P1/P2 scope, D10 deviation, migration-guide deprecation timeline, PR policy, staging as the E2E target | BL-008, BL-009, BL-011–BL-013, BL-015, BL-017, BL-018 | Decided (REQ-008) |
| Staging reachable (`ssh root@staging.bitbrat.lan`); api-gateway host port reachable from the workstation | BL-001, BL-011, BL-012, BL-017 | To verify read-only in BL-001 (HTTP health only) |
| Local `gcloud auth print-access-token` (staging pre-deploy hook) | BL-017 | To verify before deploying |
| Human confirmation of the staging plan: deploy (including gateway hardening effects), flag and allowlist, D19 rule upsert, E2E token with `mcp:import`, temporary fixture container, fixture stop/start, cleanup | BL-017 | Requested when BL-017 starts |

## 13. Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| SSRF / secret exfiltration | High | D3 deny-by-default allowlist, always-deny addresses, no redirects, checks on every connect; D7 secrets by reference; D2 no stdio; D16 token permission; flag default off |
| Gateway principal bypassed | High | D15 removes the escalation; D16 authorizes on the stamped principal; regression tests use the exact REQ-004 sequences; S5/S6 on staging. Residual risk: the unauthenticated bus can forge any event (follow-up) |
| An imported schema breaks every llm-bot request | High | D6 validation and normalization; invalid tools skipped; `MCP_IMPORT_MAX_TOOLS`; S11 chat check |
| An external server collides with a Bit's name or tools | High | D4 `ext-` prefix; D5 qualified ids and never-overwrite rule; Bit hosts denied (D3) |
| Gateway hardening breaks existing dev workflows (`event.send` relying on the automatic grant) | Medium | Local-only `API_GATEWAY_DEV_AUTO_GRANT`; docs on tokens with `event:inject`; S6 regression check of chat and `message.send` |
| Routing rule missing or outranked on an environment | Medium | Seeded rule; BL-001 audits each environment's rule list and priorities; the timeout hint names the rule; router test with the seeded set |
| Stale requests executed when the flag is turned on (JetStream backlog) | Medium | D17 expiry |
| A failed import leaves a reconnect loop or half-registered tools | Medium | D8 awaitable connect without reconnect on first failure; nothing active on failure; S7 |
| The tool v1 → v2 switch breaks an unknown consumer | Low | No consumer in the repo; BL-001 lists staging JetStream consumers on `internal.tool.>` read-only before the switch |
| Imported tools increase llm-bot's token cost | Medium | `MCP_IMPORT_MAX_TOOLS` default 25; `toolFilter` documented as the norm; token use recorded in S11 |
| Imported tools reach llm-bot only after it reconnects | Medium | D14 (BL-013, P1); documented in the guide |
| A dead external server stays `active` and every call costs retries | Medium | D10 probe (P1); status gate warns on `degraded` |
| Staging is shared; `--all` restarts infrastructure; a test container, rule row and token are added | Medium | Plan confirmed first; every addition removed or decided in S12 |
| Single-replica assumption (per-server serialization is per process) | Low | Unchanged from Sprints 70/71; documented |

## 14. Definition of Done

AGENTS.md §3 Project-Wide DoD, with no overrides. Additionally: every backlog item is `done` with evidence, or `deferred`/`cancelled` with human direction; `validate_deliverable.sh` passes; staging E2E evidence is in `verification-report.md`; the branch is pushed per §10.
