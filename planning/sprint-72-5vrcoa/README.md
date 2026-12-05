# Sprint 72: Extensibility: External MCP Server Import

Import tools from third-party MCP servers into tool-orchestrator through the platform's event flow. Clients (`brat tool import`, dev MCP `mcp.import`) send `mcp.import.requested.v1` through api-gateway; event-router routes it to tool-orchestrator, which checks a deny-by-default policy, connects over Streamable HTTP, registers the selected tools as `external.<server>.<tool>`, and replies with `mcp.import.completed.v1` / `.failed.v1`. Every event the sprint publishes is InternalEventV2 (tool lifecycle events moved to `internal.tool.*.v2`), and api-gateway's permission model is hardened. Off by default.

**Status**: **Complete** (human declaration 2026-12-05, `completionMode: normal`; REQ-031). Staging E2E S1–S13 passed with five defects found and fixed ([verification report](verification-report.md)).

- Plan: [execution-plan.md](execution-plan.md) (rev. 2, approved REQ-008) · Backlog: [backlog.yaml](backlog.yaml) · Log: [request-log.md](request-log.md)
- User guide: [External MCP Server Import](../../documentation/guides/external-mcp-import.md) · Bit authors: [Tool Lifecycle Migration Guide](../../documentation/guides/tool-lifecycle-migration.md) · [api-gateway permissions](../../documentation/services/api-gateway.md)

## Deliverables

| Area | What | Key files |
|------|------|-----------|
| Contracts | `mcp.import.{requested,completed,failed}.v1` InternalEventV2 types, strict request guard, schema, topics | `src/types/events.ts`, `documentation/schemas/mcp-import-event.v1.json` |
| Tool events v2 | `internal.tool.*.v2` (`tool.<type>.v2`), shared service-event builder, v1 retired; Redis idempotency honours an explicit `idempotencyKey` | `src/common/events/service-event.ts`, `tool-event-publisher.ts`, `idempotency-middleware.ts` |
| Gateway hardening | Token-derived permissions, display-only `?userId=`, `ingress.principal`, correlated error frames, local-only dev grant | `src/services/api-gateway/{auth,principal,ingress,error-frame}.ts` |
| Routing | Seeded rule `mcp-import-request` (priority 5) + single-row upsert SQL | `tools/brat/src/seeding/seed-data-definitions.ts` |
| Import | Policy, connect guard, handler, rows, re-import/removal, liveness probe | `src/apps/tool-orchestrator-service/modules/import/` |
| Client support | External kind, no-redirect fetch, lenient `tools/list`, `connectAndDiscover`, `refreshTools` | `src/common/mcp/client-manager.ts` |
| Execution | External tools called by remote name, no internal `_meta` | `modules/gateway/tool-gateway.ts` |
| Entry points | `brat tool import`, dev MCP `mcp.import`, dev MCP context gateway URLs | `tools/brat/src/oclif-commands/tool/import.ts`, `tools/brat/src/business/mcp-import-request.ts`, `tools/brat/src/dev-mcp/tools/mcp-import.ts` |
| llm-bot | Debounced tool re-list on tool events v2 | `src/services/llm-bot/tool-refresh.ts`, `src/common/mcp/tool-list-refresher.ts` |
| Fixture | Dependency-free external MCP server for tests and staging | `tools/fixtures/external-mcp-server/server.ts` |
| Docs | Import guide, api-gateway permissions, migration guide, references, topic catalog | `documentation/` |

## Feature Flags and Settings

| Flag / setting | Default | Scope |
|----------------|---------|-------|
| `tool.external.import.enabled` (`ENABLE_EXTERNAL_MCP_IMPORT`) | `false` | tool-orchestrator: import subscription and liveness probe |
| `EXTERNAL_MCP_ALLOWED_HOSTS` | empty (deny all) | tool-orchestrator |
| `MCP_IMPORT_TIMEOUT_MS` / `MCP_IMPORT_MAX_TOOLS` / `MCP_IMPORT_REQUEST_MAX_AGE_MS` | 30000 / 25 / 300000 | tool-orchestrator |
| `EXTERNAL_MCP_PROBE_INTERVAL_MS` / `EXTERNAL_MCP_PROBE_FAILURES` | 60000 (0 off) / 3 | tool-orchestrator |
| `API_GATEWAY_DEV_AUTO_GRANT` | `false` (`true` in `env/local`) | api-gateway |
| `tool.lifecycle.events.enabled` (Sprint 71) | `false` | tool-orchestrator publishes tool events v2; llm-bot refreshes on them |

None is an `architecture.yaml` `env:` key (source-guard test). **Not flag-gated, by design**: the gateway hardening (security fix) and the tool-event v1 → v2 switch.

## Design Decisions (D1–D19, approved REQ-008)

| ID | Decision |
|----|----------|
| D1 | Three InternalEventV2 import events; strict request payload; outcome with per-tool results; fixed error codes; `requestedBy` from the gateway principal |
| D2 | Streamable HTTP only (`sse` alias); stdio rejected |
| D3 | Deny-by-default allowlist; loopback, link-local/metadata, unspecified and IPv4-mapped always denied (literal and after DNS); platform hosts denied; no redirects; checks on every connect |
| D4 | `ext-` server names; `NAME_CONFLICT` for Bit/own names |
| D5 | Identity `mcp:<server>/<tool>`, `<server>.<tool>`, namespace `external`; never adopt another origin's rows |
| D6 | Per-tool name/schema/size validation; filter first; `NO_TOOLS_MATCHED`, `TOO_MANY_TOOLS` |
| D7 | Credentials by `EXTERNAL_MCP_*` reference only |
| D8 | Handler order guard → expiry → authz → dedupe → serialize → policy → connect; outcome via `next()` + notification; `tool.import` stub removed |
| D9 | Re-import refresh and removal (P1) |
| D10 | Liveness probe; `degraded (external.unreachable)`; exact recovery (P1; deviation from IP "deprecated" accepted) |
| D11 | Entry via api-gateway plain frames; shared helper; ContextResolver URLs; token order |
| D12 | One flag; optional settings; not `architecture.yaml` env keys |
| D13 | Migration guide in `documentation/guides/tool-lifecycle-migration.md`; deprecation timeline per REQ-008 |
| D14 | llm-bot refresh on tool events v2 (P1 per REQ-008) |
| D15 | Gateway hardening (token-only permissions, display-only override, `ingress.principal`, error-frame ids, local dev grant) |
| D16 | Import authorization: authenticated, not injected, `mcp:import` |
| D17 | Request expiry on `ingress.ingressAt` |
| D18 | Every published event InternalEventV2; tool events on `.v2` |
| D19 | Routing rule `mcp-import-request`; staging single-row upsert |

### Recorded during implementation (within approved scope)

- **Dedupe of v2 tool events** (REQ-012): a batch shares its cause's correlationId, and Redis idempotency keyed on it would drop events 2..N. Tool events v2 carry `idempotencyKey = eventId`, and Redis idempotency now prefers an explicit `idempotencyKey` attribute (same rule as message-bus dedupe; unchanged for existing publishers).
- **Seeded tokens never validated** (REQ-016): `brat seed` stores the owner as `data.userId`; the gateway read only `uid`/`user_id`. Fixed; on staging, seeded-token connections become authenticated (with no permissions).
- **SDK rejects a whole `tools/list`** for one non-object schema (REQ-014): external discovery lists leniently and validates per tool.
- **Execution used `canonicalName` and sent `_meta`** (REQ-015): external tools now use the remote name and send no internal metadata.
- **Rows before record, with rollback** (REQ-018); **unchanged re-import reported `skipped (UNCHANGED)`**; record `toolFilter` = imported names.
- **Removal context** gains trigger `import` and the request's correlationId (REQ-019).

## Testing

- Unit and integration (Jest): contracts and schemas, policy (77), handler (28, every code), refresh/removal (9, Bit rows compared after each test), probe (10, fake timers), gateway hardening (24, REQ-004 sequences), routing rule (6, full seeded set), client manager with the fixture over real HTTP (19), entry points (CLI 11, helper 18 incl. real `ApiGatewayClient`, dev MCP 9), llm-bot refresh (12).
- In-process chain: IngressManager → RouterEngine (seeded rules) → handler → EgressManager → WebSocket frame, then ToolGateway execution reaching the fixture with a metric.
- `validate_deliverable.sh` and the staging E2E (S1–S13): see `verification-report.md`.

## Deployment Effects

- Gateway hardening takes effect on deploy (no flag): `?userId=brat-dev-mcp:*` no longer grants `event:inject` on staging/production; seeded tokens authenticate.
- Tool lifecycle events move from v1 to v2 topics on deploy (no v1 consumers exist).
- Import stays off until `ENABLE_EXTERNAL_MCP_IMPORT=true`, `EXTERNAL_MCP_ALLOWED_HOSTS` and the `mcp-import-request` rule are in place, and a token has `mcp:import`.

## Rollback

- Import: flag off; remove servers (`brat tool import <server> --remove`) or run the rollback SQL in the [guide](../../documentation/guides/external-mcp-import.md#rollback); delete the routing rule row.
- Gateway hardening and tool events v2: revert the commits and redeploy.
