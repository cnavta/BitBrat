# Request Log – sprint-72-5vrcoa

## Request 1
**Timestamp**: 2026-12-03T18:24:52.505Z
**Prompt**: Start sprint
**Interpretation**: User initiated sprint via MCP start-sprint tool (unified worktree model)

**Details**:
- Title: Sprint 72: Extensibility - External MCP Server Import
- Goal: Enable importing tools from external (third-party) MCP servers into the tool-orchestrator registry using the same event-driven pattern as internal Bits: internal.mcp.import.requested/completed/failed.v1 events, a tool-orchestrator import handler with selective tool filtering, a dev MCP mcp.import tool and a brat CLI `tool import` command, imported tools executable through tool-orchestrator under the Sprint 71 status, lifecycle-event and metrics rules, plus user documentation and the Bit-author migration guide. All behavior feature-flagged and validated end-to-end.
- Owner: christophernavta

**Actions**:
- Created git worktree: .worktrees/sprint-72-5vrcoa/
- Created feature branch: feature/sprint-72-5vrcoa-sprint-72-extensibility-extern
- Created planning directory in worktree: .worktrees/sprint-72-5vrcoa/planning/sprint-72-5vrcoa/
- Created sprint-manifest.yaml in worktree

**Artifacts** (all in worktree, on feature branch):
- .worktrees/sprint-72-5vrcoa/planning/sprint-72-5vrcoa/sprint-manifest.yaml
- .worktrees/sprint-72-5vrcoa/planning/sprint-72-5vrcoa/request-log.md

**Note**: This sprint uses the unified worktree model where ALL sprint work (code + planning artifacts)
happens in the worktree. After PR merge, planning artifacts will be in main repo at planning/sprint-72-5vrcoa/

**Traceability note (added in REQ-002)**: the human's wording was "We are starting a new sprint." with the Lead Implementor role assigned. Following the Sprint 71 precedent (Sprint 71 REQ-001 note), it was treated as the explicit "Start sprint" instruction (Rule S1). Preconditions checked before start: `check-sprint-status` reported no active sprint; every manifest in the main checkout and in the sprint 70/71 worktrees is `complete`. Local `main` is stale (`543ade43`); `origin/main` = `48028894` (Release 0.53.0), which includes Sprint 71, and the sprint branch is based on it. Worktree verified: `pwd` = `.worktrees/sprint-72-5vrcoa`, branch `feature/sprint-72-5vrcoa-sprint-72-extensibility-extern`, status clean except the new planning directory. `check-sprint-status` also listed six worktrees of completed sprints (66–71); they are left untouched (cleanup is a human decision).

---

## REQ-002 – Planning: Sprint Execution Plan and prioritized backlog
**Timestamp**: 2026-12-03T18:40:18Z
**Human intent**: As Lead Implementor, read `planning/sprint-69-jgzfwu/implementation-plan.md` and `technical-architecture.md` and the results of Sprints 70 and 71 once the sprint is initialized. Then produce a Sprint Execution Plan and a trackable, prioritized YAML backlog that breaks Sprint 72 into achievable, verifiable tasks.

**LLM interpretation**: Sprint 72 is the IP's "Extensibility - External MCP Import" phase (IP Sprint 72 Tasks 1–9), built on the code that Sprints 70 and 71 actually shipped rather than on the TA's assumed helpers. This is the planning phase only; no implementation before approval (AGENTS.md §2.4).

**Inputs read**:
- IP: overview, the Sprint 72 section, rollout (Phase 3), testing, monitoring, success metrics
- TA: §1–3 (incl. §3.4), §7, §8, §9, §10.3–10.4, §11, App. A–B
- Sprint 70: verification report, key learnings, retro follow-ups
- Sprint 71: verification report, retro, key learnings, README decisions and follow-ups, execution plan and backlog (format reference)
- Template: `documentation/reference/execution-plan-template.md`. `documentation/reference/backlog-template.md` does not exist; the backlog follows the AGENTS.md §2.3.1 schema and the Sprint 71 backlog format.

**Code survey** (read-only; two delegated surveys plus spot checks of `client-manager.ts:230-264`, `bridge.ts:25-40`, `tool-orchestrator-service.ts:888-930, 1530-1560, 2627-2730, 2768-2780`, `tool-registry.ts:45-75, 325-350`, `events.ts:575-590`, `env/staging/global.yaml` bus keys only):
- The TA's `discoverAndRegisterTools` does not exist. `connectServer` never throws and reconnects forever on failure.
- `transport: 'sse'` is already Streamable HTTP; anything else is stdio with the orchestrator's full environment.
- `${VAR}` header interpolation resolves any orchestrator variable (secret exfiltration risk if request-supplied).
- Bridge ids are not server-qualified, and canonical names are globally unique, so external tools would be dropped or merged silently.
- The self-import guard checks names only. The Sprint 71 heartbeat monitor ignores non-Bit servers. Coordinator transitions are keyed by origin name, so a Bit-named external server would collide.
- The `tool.import` stub throws and is served to llm-bot.
- Nothing in brat publishes to the bus. Dev MCP reaches only the api-gateway WebSocket, which forces `internal.ingress.v1`.
- Staging NATS `4222` is published without auth; staging `BUS_PREFIX` is `staging.`; `MCP_MAX_TOOLS_LIST` is 1000 on staging.
- `planning/sprint-69-jgzfwu/MIGRATION-GUIDE.md` does not exist.

**Baseline** (worktree): `npm ci` OK, with the same install-scripts policy warning as Sprint 71; `npx tsc --noEmit` clean (exit 0). No test run yet; the targeted baseline run happens with BL-002.

**Conflicts in the source documents**, resolved in the plan:
- Import event shape: IP Task 2 is flat (`url/name/toolFilter`), TA §3.4 is structured. Resolved by D1 (TA shape, adapted).
- External server stopped: IP scenario 6 says "deprecated". Sprint 71 status semantics say `degraded`. Resolved by D10.
- Migration guide location: IP names the Sprint 69 directory. Resolved by D13 (`documentation/guides/`).

**Outputs**:
- `planning/sprint-72-5vrcoa/execution-plan.md`: objective, code baseline, decisions D1–D14, scope, deliverables map, order, acceptance, testing and staging scenarios S1–S11, deployment, PR policy, dependencies, risks, DoD
- `planning/sprint-72-5vrcoa/backlog.yaml`: BL-001…BL-018, all `todo` / `approval: pending`. P0 ×12, P1 ×5, P2 ×1. Estimate 48–76 h, plus 3–5 h for P2 BL-013.

**Decisions requested from the human**:
1. Approve the plan and D1–D14, especially the deviations: stdio rejected (D2), deny-by-default host allowlist (D3), `ext-` name prefix (D4), `degraded` rather than `deprecated` for unreachable servers (D10), migration guide in `documentation/guides/` (D13).
2. Keep the P1 items BL-008 (re-import/removal) and BL-009 (liveness probe) in scope; include or defer the P2 item BL-013 (llm-bot refresh on tool events).
3. The `internal.mcp.registration.v1` deprecation timeline to state in the migration guide (proposed: IP Phase 3 conditions, earliest removal 90 days after Sprint 72 merges).
4. Confirm the PR policy (proposed: same as Sprints 70/71; the human creates the PR after the push).
5. Confirm staging as the E2E target, with the deploy plan confirmed again before BL-017. The plan includes a temporary fixture container on the staging network.

**State changes**: none to code. Manifest stays `planning`. No commits yet; the planning artifacts will be committed after approval as the first sprint commit.

---

## REQ-003 – Orientation: review of sprint artifacts (new session)
**Timestamp**: 2026-12-03T21:35:36Z
**Human intent**: "We've just started Sprint 71 and created this worktree. Please familiarize yourself with the sprint artifacts."

**LLM interpretation**: Read-only orientation in a new session. The worktree, manifest and branch are Sprint 72 (`sprint-72-5vrcoa`); Sprint 71 is complete and merged (`48028894`), so "Sprint 71" was taken to mean this sprint. Clarification requested in the reply.

**Read**: `sprint-manifest.yaml`, `request-log.md`, `execution-plan.md`, `backlog.yaml`, AGENTS.md §0–2.5.

**Read-only spot checks** (no state change):
- `@modelcontextprotocol/client` `StreamableHTTPClientTransport` calls `fetch` with no `redirect` option, so redirects are followed by default. It accepts a custom `opts.fetch`. Implication for D3: an allowlisted host could redirect to a denied address. Raised as a proposed D3 amendment.
- `tools/brat/src/orchestration/docker/environment-resolver.ts:66-71` merges all of `.secure.<env>/.env` into every service's environment without per-service filtering. Implication for D7: an `EXTERNAL_MCP_*` secret placed there reaches tool-orchestrator without an `architecture.yaml` entry (D12-compatible). It also confirms that tool-orchestrator's `process.env` holds every platform secret, which is the exfiltration risk D7 addresses.

**State changes**: this entry only. Manifest stays `planning`; backlog unchanged; approval of REQ-002 still pending.

---

## REQ-004 – Investigation: api-gateway as the import entry point (challenge to D11)
**Timestamp**: 2026-12-03T21:40:03Z
**Human intent**: The plan says dev MCP and brat cannot send these events, but sending events is a responsibility of api-gateway, which `brat chat` already uses. Investigate whether anything in that path prevents its use or modification.

**LLM interpretation**: Read-only investigation of the api-gateway WebSocket path (server, auth, ingress, egress) and its clients (`brat chat`, dev MCP `ApiGatewayClient`/`messaging.ts`), plus event-router handling of non-chat types. This may revise D11; the plan and backlog stay unchanged until the human decides.

**Findings** (code references; no state change):
- The plan's statement describes the current code accurately, but its conclusion does not follow from it. `IngressManager` hard-codes `INTERNAL_INGRESS_V1` for both frame types (`src/services/api-gateway/ingress.ts:93, 272`). That is a small, modifiable restriction, not a structural barrier. The gateway publishes through the platform publisher, so it works on any bus and has no `ensureStream` problem.
- **Security, pre-existing**: `?userId=brat-dev-mcp:*` overrides the authenticated identity without being tied to the token (`src/apps/api-gateway.ts:204-210`). Permissions are then derived from the overridden id by prefix (`auth.ts:284-293`). With `API_GATEWAY_ALLOW_ANONYMOUS_WS: true` (local `env/local/api-gateway.yaml:18`; staging overlay also true; staging host port 3009 published), an unauthenticated client obtains `event:inject`, and the `userId === 'anonymous'` check (`ingress.ts:164-175`) is bypassed. Token-level permissions are fetched but discarded (`auth.ts:243`); `getUserPermissions` looks up by uid with `LIMIT 1` (`auth.ts:299-301`). Dev MCP relies on this: for agent-dev it generates an unregistered random token (`messaging.ts:200-213`) and connects as `brat-dev-mcp:chat` (`:289`).
- No reply path for import results: the gateway consumes only `internal.api.egress.v1.{instanceId}` and `internal.egress.v1` (`api-gateway.ts:142-170`).
- Gateway error frames carry no `metadata.id` (`api-gateway.ts:263-267`), and `ApiGatewayClient` drops uncorrelated frames (`api-gateway-client.ts:317-321`), so a rejection shows up as a timeout.
- Dev MCP cannot resolve a staging gateway URL: `getOrCreateClient` hard-codes `ws://localhost:3008` for local/agent-dev and throws for other contexts (`messaging.ts:257-269`). `brat chat` uses `ContextResolver` (`business/chat.ts:204-216`).
- Plain frames accept any `type` without a permission check (`ingress.ts:51-54`). Event-router sends unmatched types to the router DLQ (`router-engine.ts:61`), and its rules live in the document store. A routing-rule-based import path would therefore let anonymous clients trigger imports.

**Outcome**: Recommend replacing D11 (direct NATS `BusClient`) with a narrow, permission-gated gateway frame that publishes `internal.mcp.import.requested.v1` and relays `completed`/`failed` by correlationId. This depends on fixing the permission escalation. Human decision requested.

**State changes**: this entry only. Plan and backlog unchanged; approval of REQ-002 still pending.

---

## REQ-005 – Investigation: route import requests from ingress with event-router rules
**Timestamp**: 2026-12-03T21:42:47Z
**Human intent**: "We can make whatever rules needed in the event-router once a message is on the ingress."

**LLM interpretation**: Evaluate the no-new-publish-path design: the client sends the import request through the existing api-gateway WebSocket onto `internal.ingress.v1`; event-router rules route it to tool-orchestrator; the result returns through the routing slip's egress to the requesting socket. Read-only; plan and backlog unchanged pending decision.

**Findings** (no state change):
- Mechanically supported. Rules (`routing_rules` table, polled by `DocumentStoreRuleLoader`; seeded from `tools/brat/src/seeding/seed-data-definitions.ts`; editable through event-router's `create_rule` MCP tool) match JsonLogic on `type`, `identity.*`, `annotations`, `payload`, with `has_role` and other custom ops (`jsonlogic-evaluator.ts:74-91`). A slip can target any topic. First match wins, ascending priority (`router-engine.ts:61`); unmatched goes to the router DLQ.
- Ordering: the seeded `initial-contextualization` rule (priority 100) matches every `routing.stage == 'initial'` event and runs auth → reflex → query-analysis → event-router. An import rule needs a lower priority number, or must match at the contextualization stage after that pass.
- Reply path needs no gateway change. The gateway sets `egress.destination = internal.api.egress.v1.<instance>`, connector `api` (`ingress.ts:73-78`). `next()` with no pending step publishes there (`base-server.ts:1125`). The reply frame carries `metadata.id = correlationId`, which `ApiGatewayClient` matches. Frame payload is the best candidate's text, otherwise `event.payload` when no candidates array is present (`egress.ts:58-80`, `selection.ts:70-91`).
- The auth step resolves `identity.user` (with roles) from `<identity.external.platform>:<identity.external.id>` (`src/services/auth/enrichment.ts:54-62`), with an email fallback that reads `payload.email` (`:27-33`). Roles are therefore only as trustworthy as those identity fields. With `event.inject.v2` the client sets `identity` wholesale. `event:inject` is obtainable without a token (REQ-004). So a client can claim an existing privileged user's id unless the gateway marks injected events in a field it always overwrites and the import path rejects them. Whether the email fallback can attach another user's roles was not verified.
- Gateway issues from REQ-004 that disappear on this path: #2 (hard-wired ingress topic) and #3 (reply path). Still relevant: #1 (identity override/permissions), #4 (uncorrelated error frames, now minor), #5 (dev MCP cannot resolve a staging gateway URL). #6 becomes the identity-trust requirement above.

**Outcome**: Viable and simpler than REQ-004's gateway-frame proposal. Would replace D11 and drop BL-010; changes D1 (request becomes an Envelope v1 event routed by event-router; completed/failed may remain plain-JSON notifications). Requires gateway identity hardening, one or two seeded routing rules (plus an approved `create_rule` write on staging) and a dev MCP URL-resolution fix. Human decision requested.

**State changes**: this entry only.

---

## REQ-006 – Plan rev. 2: gateway hardening, gateway/event-router entry path, InternalEventV2 for every published event
**Timestamp**: 2026-12-03T23:44:59Z
**Human intent**: "Ok, let's harden the gateway and move forward with this. Let's also update the spec though to make sure all events published are InternalEventV2 based events."

**Decisions recorded (human)**:
- Import requests enter through api-gateway and are routed by event-router rules (REQ-005 approach). The direct NATS `BusClient` (rev. 1 D11, BL-010) is dropped.
- Harden api-gateway (REQ-004 issue 1 and related).
- Event scope, chosen through a question: **"Import + tool events"**. New import events are InternalEventV2. Sprint 71 tool lifecycle events move to `internal.tool.*.v2` as InternalEventV2, and v1 publishing is retired (no consumers in the repo). Bit lifecycle, heartbeat and `mcp.registration` events stay plain JSON v1.

**Read-only checks for the revision**:
- `ToolLifecycleEventV1` topics have no consumer in `src`/`tools` (catalog says "(none yet)"). Bit lifecycle and heartbeat topics are consumed by tool-orchestrator and published by `base-server.ts`.
- InternalEventV2 `type` is an open union. Service-event precedent: `event-stream-analyzer-service.ts:767-800` (system ingress, identity and egress) and `auth-service.ts:118-150` (routing stage `meta`).
- `nats-driver.ts:318-345`: durable push consumers set no deliver policy (default: all retained messages). Hence D17, request expiry.
- auth's `create_api_token` stores `user_id` and cannot set permissions (`auth-service.ts:403-470`, `gateway-token-store.ts:160-180`). The gateway's `data->>'uid'` permission lookup therefore never matches auth-created tokens.
- `brat seed` upserts every seeded routing rule (`postgres-seed-writer.ts:185-200`), and `create_rule` maps service names to topics (`rule-mapper.ts`). Hence D19: on staging, a single-row upsert of the new rule only.

**Plan changes** (`execution-plan.md` rev. 2):
- **Revised decisions**:
  - D1: three InternalEventV2 event types with typed payloads; `requestedBy` derived from the gateway principal; codes `FORBIDDEN` and `EXPIRED` added.
  - D3: redirects refused; address checks on every connect (the REQ-003 finding).
  - D8: the handler consumes the routed step topic and replies with `next()` plus a notification.
  - D11: entry through api-gateway with a shared helper and `ContextResolver`.
  - D12: `MCP_IMPORT_REQUEST_MAX_AGE_MS` and `API_GATEWAY_DEV_AUTO_GRANT` added. Gateway hardening and the tool v1 → v2 switch are deliberately not flag-gated.
  - D14: the llm-bot refresh consumes v2.
- **New decisions**: D15 gateway hardening, D16 import authorization on `ingress.principal` plus the `mcp:import` permission, D17 request expiry, D18 InternalEventV2 everywhere (tool events v2, shared service-event builder), D19 routing rule.
- **Other sections**: baseline, scope, deliverables, explicit working order, acceptance (12 criteria), testing (gateway regression, router and chain tests), staging scenarios S1–S13, deployment effects, dependencies, risks.

**Backlog changes** (`backlog.yaml`; IDs stable, new items appended per AGENTS.md §2.3.1):
- BL-010 `todo → cancelled`, by human direction (REQ-005/REQ-006).
- New items: BL-019 api-gateway hardening (P0, 4–6 h), BL-020 import routing rule (P0, 1–2 h), BL-021 tool lifecycle events v2 (P0, 4–6 h).
- Materially revised, with history entries: BL-001, BL-002, BL-003, BL-004, BL-005, BL-006, BL-007, BL-008, BL-009, BL-011, BL-012, BL-013, BL-014, BL-015, BL-016, BL-017.
- Working order is now explicit in `meta.working_order` and plan §6: BL-001, 002, 003, 021, 004, 005, 006, 019, 020, 007, 008, 009, 011, 012, 013, 014, 015, 016, 017, 018.
- Estimate is now 58–90 h, plus 3–5 h for P2 BL-013. Checked: the YAML parses, totals match, and no dependency is on a cancelled item or out of order.

**Manifest**: goal updated to describe the gateway/event-router path, InternalEventV2 events and gateway hardening. Status stays `planning`.

**Still awaiting human approval** (AGENTS.md §2.4): plan rev. 2 and D1–D19, especially:
- the two unconditional changes (D15 hardening, D18 v1 → v2 switch);
- `API_GATEWAY_DEV_AUTO_GRANT` as the local-only dev escape hatch;
- `mcp:import` granted by documented SQL rather than `create_api_token`.

Also still open from REQ-002: P1/P2 scope, the `internal.mcp.registration.v1` deprecation timeline, PR policy, and staging as the E2E target.

**State changes**: `execution-plan.md`, `backlog.yaml`, `sprint-manifest.yaml` (goal) and this entry. No code changes; nothing committed. The planning artifacts are committed as the first sprint commit after approval.

## REQ-007 – Question: overview of the open P1/P2 scope decisions
**Timestamp**: 2026-12-04T00:00:00Z
**Human intent**: "Give me an overview of the decisions needed on P1 and P2 again"

**Action**: read-only. Summarized from `backlog.yaml` and `execution-plan.md` rev. 2: BL-008 (D9), BL-009 (D10, including the degraded-vs-deprecated deviation), BL-011/BL-012 (entry points; P0 BL-014 and staging S1/S3 depend on them, so promotion to P0 is proposed), BL-013 (D14, P2; if deferred, S11 needs an approved llm-bot restart). BL-010 is already cancelled. No artifacts changed.

**Still awaiting human approval**: unchanged from REQ-006.

## REQ-008 – Decisions: P1/P2 scope, deprecation timeline, PR policy, staging target
**Timestamp**: 2026-12-04T14:35:39Z
**Human intent**: "Ok, accept the recommendations and deprecation timeline, I always create PRs, and yes, for now, always use staging as the test target."

**Decisions recorded (human)**:
- The REQ-007 recommendations are accepted:
  - BL-011 (`brat tool import` + shared helper) and BL-012 (dev MCP `mcp.import`) are promoted from P1 to P0.
  - BL-008 (re-import/removal, D9) stays in scope as P1.
  - BL-009 (liveness probe, D10) stays in scope as P1. The D10 deviation from IP scenario 6 is accepted: unreachable external servers' tools become `degraded`, not `deprecated`.
  - BL-013 (llm-bot refresh, D14) is included and moved from P2 to P1. S11 relies on its refresh rather than an llm-bot restart.
- Deprecation timeline for `internal.mcp.registration.v1` (D13, BL-015): IP Phase 3 conditions, earliest removal 90 days after this sprint merges.
- PR policy: the human always creates PRs. The LLM pushes the verified branch once and never opens a PR.
- Test target: staging, for now always (BL-017).

**Artifact changes**:
- `execution-plan.md`: status, estimate (61–95 h), D10, D13, D14, scope, deliverables, diagram, acceptance 10, S11, §8 staging note, §10 PR policy, §12 dependencies and the llm-bot risk row updated.
- `backlog.yaml`: priorities changed (BL-011/BL-012 P0, BL-013 P1). BL-015, BL-017 and BL-018 acceptance updated. History entries (REQ-008) added to BL-008, BL-009, BL-011, BL-012, BL-013, BL-015, BL-017 and BL-018. Priority legend, estimate (61–95 h) and source updated. Checked: the YAML parses, totals match, no dependency on a cancelled item or out of order. Counts: P0 ×17, P1 ×3 (+1 cancelled), P2 ×0.

**Approval** (same turn, through a question): the LLM asked for explicit approval of plan rev. 2 and D1–D19. The question named the three choices not yet confirmed directly: (1) D15 gateway hardening and the D18 tool-event v1 → v2 switch are not flag-gated; (2) `API_GATEWAY_DEV_AUTO_GRANT` is a local-only dev escape hatch; (3) `mcp:import` is granted by documented SQL rather than `create_api_token`. The human answered **"Approve rev. 2 (Recommended)"**. AGENTS.md §2.4 is satisfied; the approval covers this plan as written (Rule S6).

**Actions after approval**:
- Manifest `planning` → `in-progress` via MCP `update-sprint-status`. The tool also updated the derived `planning/sprint-index.yaml` in the main checkout, which is not part of this branch (same as Sprint 71).
- `backlog.yaml`: all 20 non-cancelled items set to `approval: approved` with a REQ-008 history entry; `sprint.status: in-progress`. BL-010 stays `cancelled` / `not-required`.
- `execution-plan.md`: status line and the §12 approval row record approval (REQ-008).

**Next**: commit the planning artifacts as the first sprint commit, then start BL-001 (staging read-only baseline; worktree overlay and secure-file copy).

**Commit** (first sprint commit): staged only `planning/sprint-72-5vrcoa/` (`backlog.yaml`, `execution-plan.md`, `request-log.md`, `sprint-manifest.yaml`). Validation: `backlog.yaml` and the manifest parse with js-yaml; status and approval values, blocked reasons, dependencies (none cancelled, none out of working order) and history order checked; estimate totals 61–95 h; no code changes. Command: `git commit` with subject `sprint(sprint-72-5vrcoa): record approved execution plan and backlog`.

---

## REQ-009 – BL-001 staging read-only baseline
**Timestamp**: 2026-12-04T14:41:27Z – 2026-12-04T14:43:24Z
**Context**: LLM progress within REQ-008, first approved backlog item. No staging writes. psql ran with `PGOPTIONS='-c default_transaction_read_only=on'` (verified `on`). NATS (`/jsz` monitoring endpoint, `nats consumer ls`), Loki (`query_range`) and `docker ps`/`printenv` of two non-secret settings were read-only. One ssh connection attempt failed transiently (`connect … port 22`) and succeeded on retry.

**Staging baseline (2026-12-04 ~14:42Z)**. Counts and names only:

| Check | Result |
|-------|--------|
| Storage layout | `platform_tool_registry`, `service_registry`, `routing_rules`, `bit_registry` and `api_tokens` are `id` + `data jsonb` tables (`api_tokens` also has a `permissions jsonb` column). Tool origin is `data.sourceMetadata.mcpServer.name`. No CHECK constraint on tool status |
| `platform_tool_registry` | **259 rows**: 258 `mcp` + 1 `composition`, all `active`. **0 rows with origin `tool-orchestrator`**. Newest `importedAt` 2026-12-03T17:16:33.882Z (Sprint 71 deploy 3). Origins: 18 Bits (11–25 tools each), `Tavily Web Search` (2), composition `grockle` (no origin) |
| `service_registry` | 22 records, all `active`, none with a `kind` field. 18 Bits (`internal.bit.started.v1`, `sse`); `tool-orchestrator` (`internal.mcp.registration.v1`); `tool-gateway` (`auto-registration`); **two manual non-Bit records**: `Tavily` (`stdio`, its tools carry origin `Tavily Web Search`) and `obs-mcp` (`sse`, 0 tool rows). None uses the `ext-` prefix |
| `bit_registry` | 18 docs, all `active` |
| llm-bot served tools | `llm_bot.tools_prepared` `totalTools: 293` (all with schema), latest 2026-12-03T17:33:16Z. `MCP_MAX_TOOLS_LIST` = 1000 |
| Last successful llm-bot run | `llm_bot.processed` `status: OK` at **2026-12-03T17:35:37Z** (Twitch). No chat traffic since; not a failure signal on its own |
| Containers | llm-bot and api-gateway up 21 h, healthy (Sprint 71 deploy 3) |
| `routing_rules` | 11 rules. Lowest priority in use is **10** (`contextualization-reaction-bot`, stage `contextualization` only). Only two rules can match an event at stage `initial`: `progress-to-llm-bot` (95, `type == chat.progress.v1` only) and `initial-contextualization` (100, any initial event). Every other rule requires stage `contextualization`. **D19 priority 5 is below every rule; no adjustment needed** |
| `api_tokens` | 4 tokens; **0 with non-empty `permissions`**, so no permission names in use. All 4 store the owner under `data.userId`, none under `uid`, which confirms REQ-004: the gateway's `data->>'uid'` lookup never matches. No staging token holds `event:inject` today |
| api-gateway | Host port **3003**; `GET http://staging.bitbrat.lan:3003/health` → 200 from the workstation. `API_GATEWAY_ALLOW_ANONYMOUS_WS` = `true` |
| JetStream | Stream `BITBRAT`, `max_age` 604800 s (7 days). 103 consumers, all with filter subjects. **None filters on `internal.tool.*` or uses a wildcard**, so the D18 v1 → v2 switch breaks no consumer |

**Implications for later items**:
- D9/BL-008: the manual `Tavily` and `obs-mcp` records have no `kind: 'external'`, so `remove` on them must fail with `NOT_EXTERNAL`. D4's `ext-` prefix keeps imports from colliding with them.
- D15/BL-019: staging's dev MCP `message.send` (anonymous plain frames) keeps working after hardening. `event.send` on staging already lacks a token with `event:inject`, so hardening removes only the prefix-based escalation.
- BL-017 S12: the cleanup target is 259 registry rows, 22 `service_registry` records and 293 llm-bot tools (plus whatever BL-013 adds in the meantime).

**Worktree overlay and secure files** (local only): copied the main checkout's `env/staging/` (23 files) and `.secure.staging/.env` and `gcp-credentials.json` into the worktree with `cp -p`. All 26 files, including the existing `.secure.staging/.gitignore`, are identical by `cmp`; contents not read. `git status --ignored` lists them as ignored (`!!`), not tracked: `env/staging/` via `.git/info/exclude`, the secure files via `.secure.staging/.gitignore`.

**Backlog**: BL-001 `todo → in-progress → done` (evidence: this entry). No code change; nothing to commit for BL-001 beyond the log and backlog (included in the next commit).

---

## REQ-010 – Implementation begins
**Timestamp**: 2026-12-04T14:44:42Z
**Human intent**: "Approved, begin implementation, and be sure to keep the backlog up to date as task status changes"

**LLM interpretation**: The human confirms the BL-001 result and directs implementation of the approved plan (rev. 2, D1–D19, REQ-008 scope) in the declared working order (`meta.working_order`), starting with BL-002. As in Sprint 71, `backlog.yaml` is updated at every transition (start, block, done, material revision) per AGENTS.md §2.3.1, not only at closeout. WIP limit 1: one item `in-progress` at a time. Commits follow the planned commit units (plan §6). No staging writes until the BL-017 deploy plan is confirmed. No push until closeout (§2.8).

## REQ-011 – BL-002 import contracts; BL-003 flag and settings
**Timestamp**: 2026-12-04T14:44:51Z – 2026-12-04T14:52:16Z
**Context**: LLM progress within REQ-010.

**BL-002** (`todo → in-progress → done`):
- `src/types/events.ts`, Sprint 72 section:
  - three topic constants `INTERNAL_MCP_IMPORT_{REQUESTED,COMPLETED,FAILED}_V1`, three type constants `MCP_IMPORT_{REQUESTED,COMPLETED,FAILED}_TYPE`, and `MCP_IMPORT_RESULT_ANNOTATION_KIND` (`mcp.import.result`);
  - payload types `McpImportRequestPayloadV1`, `McpImportCompletedPayloadV1`, `McpImportFailedPayloadV1`, `McpImportRequestedBy`, the fixed `MCP_IMPORT_ERROR_CODES` (14 codes) and event aliases `McpImport{Requested,Completed,Failed}Event` (InternalEventV2 intersections);
  - `validateMcpImportRequestPayload` (returns a reason for INVALID_REQUEST messages), the payload guards, an exported `isInternalEventV2Envelope`, and three event guards.
- **Contract precisions within D1** (no change to approved behavior):
  - `transport` and `url` are optional in the type and required by the guard for `action: 'import'`. A removal needs only `serverName`.
  - The request guard is a strict whitelist. It rejects the D1 forbidden fields (`command`, `args`, `env`, `headers`), plus `connectionConfig` (the TA shape), a client-declared `requestedBy` (D16: derived from the principal), top-level `autoUpdate`, `options.autoUpdate: true`, any key in `auth` other than `type`/`secretRef` (so a literal token can't be sent, D7), and any unknown field.
  - Size caps: `serverName` ≤ 64, `url` ≤ 2048, lists ≤ 256 entries of ≤ 256 characters, `secretRef` ≤ 128, `client.version` ≤ 64.
  - A failed event may carry an empty `serverName` when the request had none.
- `documentation/schemas/mcp-import-event.v1.json`: the InternalEventV2 envelope with the three payload variants (`allOf`/`if`). A test keeps the schema's error-code enum equal to the TypeScript list.
- `src/types/__tests__/mcp-import-events.test.ts`: 77 table-driven tests. Every accept and reject case is checked against both the guard and the JSON schema.
- `architecture.yaml`:
  - three `messaging.topics` entries: `requested` (producer event-router, consumer tool-orchestrator), and `completed`/`failed` (notifications, no consumer yet);
  - a new tool-orchestrator `topics` block listing what it consumes (`mcp.registration`, `bit.started`/`stopped`/`heartbeat`, `mcp.import.requested`) and produces (tool v1 topics until BL-021, import outcomes).
  - Side effect, reviewed: `tools/brat/src/context/parse-dependencies.ts:95` makes services with `topics.consumes` depend on event-router in compose files generated by `brat context create`. That is accurate for tool-orchestrator now. The staging deploy does not use this generator.
- `documentation/reference/topic-catalog.md`: three Quick Reference rows and an "External MCP Import Topics" section (flag, the five-step gateway → event-router → tool-orchestrator → egress flow, payloads, error codes, no-secrets rule).

**BL-003** (`todo → in-progress → done`):
- Manifest flag `tool.external.import.enabled` (`ENABLE_EXTERNAL_MCP_IMPORT`, default false) and `FF_EXTERNAL_MCP_IMPORT`.
- `tool-lifecycle-config.ts`:
  - five `NumericSettingSpec`s with the D12 defaults. Only the probe interval accepts `0`. Minimums: 1000 ms for times, 1 for counts.
  - `SPRINT_72_NUMERIC_SETTINGS`.
  - `readAllowedHosts()`, which normalizes entries (lowercase, trailing dot removed, deduplicated) into `{pattern, host, wildcard, port?}`. Unset or empty means `[]`, i.e. deny all. Invalid entries are dropped with a warn: bare `*`, `*.tld`, URLs, paths, bad ports, unbracketed IPv6 and underscores. Always-denied targets are left to the BL-004 policy.
- `env/local/global.yaml`: `ENABLE_EXTERNAL_MCP_IMPORT: false`, with the optional settings and defaults documented in comments (Sprint 71 style).
- `src/common/__tests__/feature-flags-sprint72.test.ts`: 27 tests. They cover the flag, the manifest default, the local default, and a source guard: none of the 8 Sprint 72 env names (flag, allowlist, `API_GATEWAY_DEV_AUTO_GRANT`, five numeric settings) appears under any `architecture.yaml` `env:` list or in `computeRequiredKeysFromArchitecture` for any service. They also cover settings defaults and invalid values, and allowlist parsing.

**Validation**: `tsc --noEmit` clean; `npm run build` OK; `brat config validate` OK; eslint clean on changed TS; `jest src/common/__tests__ src/types` 18 suites, 246 passed, 2 skipped (pre-existing).

**Commit**: staged the BL-002/BL-003 files above plus `planning/sprint-72-5vrcoa/{backlog.yaml,request-log.md}` (BL-001 to BL-003 transitions, REQ-009 to REQ-011). Subject `sprint(sprint-72-5vrcoa): add MCP import contracts and the import flag and settings`.

## REQ-012 – BL-021 tool lifecycle events v2 (InternalEventV2)
**Timestamp**: 2026-12-04T14:52:26Z – 2026-12-04T14:59:54Z
**Context**: LLM progress within REQ-010. BL-021 `todo → in-progress → done`.

**Changes**:
- `src/common/events/service-event.ts` (new): `buildServiceEvent()` creates the D18 envelope (ingress `{source:<service>, connector:'system'}`, identity `system/bitbrat`, egress `internal/system`, routing `meta` with an empty slip) with a caller-supplied correlationId, type, payload and optional time and annotations. `serviceEventBusAttrs(event, idempotencyKey?)` returns `busAttrsFromEvent` plus an optional per-event idempotencyKey.
- `src/types/events.ts`:
  - v2 topic constants, `TOOL_LIFECYCLE_TOPICS_V2`, `TOOL_LIFECYCLE_EVENT_TYPES_V2` (`tool.<eventType>.v2`);
  - payload types `Tool{Registered,Updated,Deprecated,Removed}PayloadV2` (the Sprint 71 body without `v`/`correlationId`/`timestamp`) and `ToolLifecycleEventV2`;
  - the guards `isToolLifecyclePayloadV2` (reuses the v1 per-type rules) and `isToolLifecycleEventV2` (envelope, type/eventType match, parseable `ingressAt`).
  - v1 constants, types, map and guard are unchanged and carry `@deprecated` notes. The section header says v1 is no longer published.
- **Contract precision**: the new triggers `import`, `external.unreachable` and `external.recovered` are in a new `ToolLifecycleTriggerV2` (a superset). They are not added to `ToolLifecycleTrigger`, because widening it would change the v1 types, and BL-021 requires those to stay unchanged. `ToolRegistryDocument.lifecycle.degradedBy` gains `'external.unreachable'` (type only; BL-009 implements it).
- `ToolEventPublisher` publishes **only** the v2 topics and types. Each payload is wrapped with `buildServiceEvent` (`ingress.ingressAt` = the old `timestamp`, correlationId = the cause's or `tool-<type>-<eventId>`) and checked with `isToolLifecycleEventV2` before it is sent. Bus attributes: `serviceEventBusAttrs(event, payload.eventId)`. Sprint 71 behavior is unchanged: after-write only, flag checked per call, fail-open with a timeout, one event per tool, parallel batches. The service wiring now publishes `publishJson(event, attrs)`.
- **Dedupe finding and fix** (necessary for D18, behavior-neutral for existing publishers):
  - Problem: a v2 batch shares the cause's correlationId on one topic, for example one `bit.stopped` → N `tool.deprecated.v2` events. Staging and local have `REDIS_IDEMPOTENCY_ENABLED: true`, and `base-server` keyed Redis idempotency on `{topic, payload correlationId}`. Every `onMessage` consumer (BL-013's llm-bot is the first) would therefore have acked events 2..N of a batch as duplicates. The NATS consumer dedupe (`message-bus/dedupe.ts`) already prefers an explicit `idempotencyKey` attribute; the Redis layer ignored it.
  - Fix: new `resolveIdempotencyId(data, attrs)` in `idempotency-middleware.ts`. An explicit `idempotencyKey` attribute wins, otherwise the correlationId. It is used in both Redis paths in `base-server.ts`, and the duplicate log now includes `idempotencyId`.
  - Why it's behavior-neutral: the only publisher that sets the attribute today is `busAttrsFromEvent`, which sets it equal to the correlationId, so existing keys are unchanged. Persistence snapshots don't set it.
  - Tool v2 events set `idempotencyKey` to the payload's `eventId`.
- Schemas:
  - New `documentation/schemas/tool-lifecycle-event.v2.json`, generated from the v1 schema so the per-type rules are identical. The envelope is constrained to the service-event values; the payload must not contain `v`/`correlationId`/`timestamp`; type must match `eventType`; triggers are the v2 set.
  - The v1 schema has only `"deprecated": true` and a description prefix added; validation is unchanged.
- `architecture.yaml`: four v2 topic entries (producer tool-orchestrator). The v1 entries are marked `deprecated: true`, `replacedBy: internal.tool.*.v2`, `producers: []`. tool-orchestrator's `topics.produces` lists the v2 topics.
- `documentation/reference/topic-catalog.md`: Quick Reference v2 rows plus one deprecated v1 row; the Tool Lifecycle section is rewritten for v2 (envelope, correlation and idempotencyKey rule, triggers, v1 → v2 migration note).
- Tests:
  - publisher tests ported to v2, 18 tests, including the coordinator end-to-end;
  - service wiring test: v2 topic, envelope and attributes, and no v1 publisher;
  - v2 contract tests: guard and v2 schema, trigger split, rejections;
  - `service-event.test.ts`;
  - `tool-events-v1-retired.test.ts`, a source guard: no production file in `src` outside `events.ts` references the v1 topic constants, the v1 map, v1 topic literals or the v1 guard;
  - `resolveIdempotencyId` tests, including distinct Redis keys for a batch.

**Not changed**: Bit lifecycle, heartbeat and `mcp.registration` events (still plain JSON v1).

**Validation**: `tsc --noEmit` clean; `npm run build` OK; `brat config validate` OK; eslint clean on changed TS; `jest src/apps/tool-orchestrator-service src/common src/types src/services/message-bus`: 106 suites passed (5 skipped), 1601 tests passed, 40 skipped (pre-existing skips).

**Commit**: the BL-021 files above plus backlog and log. Subject `sprint(sprint-72-5vrcoa): move tool lifecycle events to InternalEventV2 v2 topics`.

## REQ-013 – BL-004 import policy module
**Timestamp**: 2026-12-04T15:00:23Z – 2026-12-04T15:04:04Z
**Context**: LLM progress within REQ-010. BL-004 `todo → in-progress → done`.

**Change**: new `src/apps/tool-orchestrator-service/modules/import/import-policy.ts`. It is pure; the only I/O is the injected `lookup`. Every rejection is a D1 code plus a message.
- `evaluateImportRequest(payload, ctx)` returns an `ImportPlan` or `{code, message}`. Order: payload shape (BL-002 guard, so env/headers/command/args → `INVALID_REQUEST`) → action → transport → name → credentials → network. No DNS lookup happens for a request rejected by the earlier checks (test).
- **D2**: `streamable-http` and `sse` map to the client's `sse` (Streamable HTTP); `stdio` → `UNSUPPORTED_TRANSPORT`.
- **D3**: `checkConnectTarget(url, {allowedHosts, deniedHosts, lookup, deniedAddresses?})`, exported so BL-006 can run it on every connect. Order: valid URL → http/https only → no userinfo → always-denied names (`localhost`, caller-supplied hosts including `*.domain` patterns such as `*.bitbrat.local`) → literal address → allowlist (exact, `*.domain` subdomains only, `host:port` with default 80/443) → DNS, checking every resolved address.
  - Always denied, even when allowlisted: loopback (127/8, ::1), unspecified (0/8, ::), link-local and metadata (169.254/16, fe80::/10), and the IPv4-mapped and IPv4-compatible forms of those, both literal and after resolution.
  - Private ranges are allowed, because an allowlisted server on the platform network has a private address.
  - An optional `deniedAddresses` set also catches an allowlisted name that resolves to a Bit's IP.
  - The WHATWG URL parser normalizes decimal and hex IPv4 forms (tested with `2130706433`).
- **D4**: `checkServerName` returns `NAME_CONFLICT` for tool-orchestrator's own name and for names held by non-external records (so `llm-bot` and `Tavily` report the conflict); any other name failing `^ext-[a-z0-9][a-z0-9-]{0,40}$` → `INVALID_REQUEST`. An existing external record means `reimport: true` (D9).
- **D7**: `checkCredentials` requires `secretRef` to match `^EXTERNAL_MCP_[A-Z0-9_]+$`, otherwise `INVALID_REQUEST`. This is a precision of the AC's "else SECRET_NOT_FOUND": a non-matching name such as `DATABASE_URL` is rejected without checking whether it exists, so other secrets can't be probed. The secretRef must also be set and non-empty in the environment, otherwise `SECRET_NOT_FOUND`. The plan carries only `{secretRef, env: {Authorization: 'Bearer ${<secretRef>}'}}`. A test asserts that no plan or error contains a secret value.
- **D5/D6**: `selectTools` and `externalToolIdentity`.
  - Identity: id `mcp:<server>/<tool>`, canonical `<server>.<tool>`, exposed `external.<server>.<tool>` (≤ 128 at the limits), namespaces `['external']`. The exposed name matches tool-orchestrator's serving rule `namespaces.join('.') + '.' + canonicalName`.
  - The filter is applied first: other tools are skipped with `FILTERED`, unknown filter names with `NOT_FOUND`.
  - Per-tool checks: name `^[A-Za-z0-9_.-]{1,64}$` (else `INVALID_NAME`); schema must be an object with root `type: 'object'`, ≤ 16 KB and pass `advertisedJsonSchema` without fallback (else `INVALID_SCHEMA`); the stored schema is the normalized one; descriptions are cut at 1024 characters; duplicate names keep the first.
  - Caps after validation: none left → `NO_TOOLS_MATCHED`; more than `maxTools` → `TOO_MANY_TOOLS`. Skip reasons are reported as `<CODE>: <detail>`.
- Tests: `modules/import/__tests__/import-policy.test.ts`, 77 table-driven tests. They cover every rule and every policy error code (`INVALID_REQUEST`, `UNSUPPORTED_TRANSPORT`, `NAME_CONFLICT`, `SECRET_NOT_FOUND`, `URL_NOT_ALLOWED`, `CONNECTION_FAILED`, `NO_TOOLS_MATCHED`, `TOO_MANY_TOOLS`), DNS rebinding on a later call, and the address classifier.

**Validation**: jest 77/77; eslint and `tsc --noEmit` clean.

**Commit**: `sprint(sprint-72-5vrcoa): add the external MCP import policy`.

## REQ-014 – BL-005 fixture external MCP server
**Timestamp**: 2026-12-04T15:04:26Z – 2026-12-04T15:07:06Z
**Context**: LLM progress within REQ-010. BL-005 `todo → in-progress → done`.

**Change**: new `tools/fixtures/external-mcp-server/server.ts`, a standalone non-Bit MCP server.
- **Dependency-free by design**: it imports only Node built-ins (`http`, plus a type-only `net` import), so the compiled `dist/tools/fixtures/external-mcp-server/server.js` runs with plain `node` in any Node container for the staging E2E. A test asserts the import list.
- **Protocol**: MCP over Streamable HTTP, stateless, with JSON responses. Supports `initialize` (echoes the client's protocol version), `ping`, `tools/list`, `tools/call`. Notifications get 202, GET on the MCP path gets 405, plus `/healthz` and a 1 MB body cap.
- **Tools**: `echo(text)`, `add(a, b)` and `fail()` (always `isError`). Options add `invalid_schema` (root type `array`) and `tool_1..n`.
- **Modes**: an optional bearer token (missing or wrong → 401, token never logged), and a redirect mode that answers every request with a 307 to a configurable location.
- **Logging**: one JSON line per `tools/call` with the tool name and the sorted argument keys only (Sprint 71 LEARN-001 evidence). A test asserts that values never appear.
- **Programmatic API**: `startFixtureServer(opts)` returns `{url, port, calls, requestCount, close}`, with port 0 in tests. `close()` also closes keep-alive connections. `optionsFromEnv` reads the `FIXTURE_*` variables, and the module starts itself when run directly, stopping on SIGTERM/SIGINT.
- **Tests** (`__tests__/server.test.ts`, 9): they use the same `Client` + `StreamableHTTPClientTransport` as `McpClientManager`. Coverage: protocol and tool results, argument-key logging, optional tools, token checks, redirect mode, health/404/405, env options, and built-ins only. `--detectOpenHandles` reports none.
- **Run check**: compiled alone with `tsc` to `/tmp` (only `require("http")`), started with `node`, `/healthz` → `ok`, `tools/call echo` → `hi`, and the call log line was written. SIGTERM stopped it cleanly; the temp directory was removed afterwards.

**Finding for BL-006** (recorded, no plan change): `@modelcontextprotocol/client` 2.x validates `tools/list` results and **rejects the whole list** when any one tool's `inputSchema` root is not `type: "object"` (`SdkError: Invalid result for tools/list`; a test documents it). With the stock `client.listTools()`, one bad tool on an external server would fail the entire import instead of being skipped as D6 requires. BL-006's external discovery must list tools with a lenient result schema (raw `tools/list`) and leave per-tool validation to the BL-004 policy.

**Validation**: jest 9/9 (no open handles); eslint and `tsc --noEmit` clean.

**Commit**: `sprint(sprint-72-5vrcoa): add the fixture external MCP server`.

## REQ-015 – BL-006 MCP client, bridge and registry adapter support for external servers
**Timestamp**: 2026-12-04T15:07:10Z – 2026-12-04T15:16:50Z
**Context**: LLM progress within REQ-010. BL-006 `todo → in-progress → done`.

**Changes**:
- **Types**:
  - `McpServerConfig` gains `kind?: 'bit' | 'external'`, `toolFilter?` and `lastImport?` (`McpServerImportInfo`); `McpServerDocument` gains `kind?` and `toolFilter?`. RegistryWatcher already passes whole records through. A test confirms the new fields reach `onServerActive`, and that a filter change reconnects.
  - `BitBratTool.external?{remoteName, lastImport?}`.
  - `ToolSourceMetadata.external?` (`ExternalToolProvenance {remoteName, correlationId?, requestedBy?, importedVia, importedAt}`).
  - `degradedBy` was already widened in BL-021.
- **`McpClientManager`** (`src/common/mcp/client-manager.ts`):
  - `setExternalConnectGuard(guard)`. Without a guard, external servers are never connected (fail closed).
  - `connectAndDiscover(config, timeoutMs)`: a one-shot connect, lenient `tools/list` and close. It throws `McpConnectError` with kind `connection` / `timeout` / `protocol` / `url-not-allowed` (plus the guard's policy `code`). It touches no client, bridge, config or reconnect state, so a first-time failure leaves no timer (tested).
  - `createNoRedirectFetch()`: `redirect: 'manual'`, and a 3xx response becomes `url-not-allowed`. Used for every request to an external server.
  - `listToolsLenient()`: `client.request(tools/list)` with a pass-through result schema and pagination. This works around the BL-005 finding that the SDK rejects the whole list when one tool schema is invalid.
  - `classifyConnectError()` and `getServerConfigs()`.
  - `connectServer` for kind `external`: the guard runs before **every** connect, followed by the no-redirect transport. Discovery uses the lenient list plus `toolFilter`, and `translateTool(tool, requiredRoles, {lastImport})`, so rows get `rbac.userRoles.required` (Bits keep the Sprint 27 rule of no server roles on tools). External servers skip resources, prompts and `list_changed` refreshes: the imported set changes only through a re-import.
  - A denied or redirecting target is not retried: the config is forgotten, so there's no backoff or monitor loop, and the watcher retries when the record changes.
  - The connection signature includes `kind` and `toolFilter`, which are undefined for Bits, so Bit signatures are unchanged (tested).
- **`bridge.translateTool`** takes an optional third argument and tags `external.remoteName`.
- **`modules/import/external-tool-rows.ts`** (new): `upsertExternalToolRow(registry, input)` writes the D5 identity.
  - Fields: id `mcp:<server>/<tool>`, canonical `<server>.<tool>`, `namespaces: ['external']` (so the registry heuristics never run), source `mcp`, `mcpServer.name`, the `external` provenance and tag `external`.
  - Outcomes:
    - `registered`.
    - `updated`, with field changes (description, inputSchema, `rbac.userRoles.required`); status and lifecycle are never touched.
    - `unchanged`.
    - `conflict`: a row of another origin, a same-origin row without import provenance, or a canonical-name clash. Such rows are left byte-identical (tested).
  - The import handler (BL-007) will use the same function.
- **`modules/import/connect-guard.ts`** (new): `createExternalConnectGuard`. It runs import-policy `checkConnectTarget` with the allowlist and with denied platform hosts: `*.bitbrat.local`, tool-orchestrator's name and container hostname, and every known non-external server's name and URL host, read on each call. It also denies **platform addresses** (what those hosts resolve to, cached 60 s), so an allowlisted third-party name re-pointed at a Bit's private IP (DNS rebinding) is refused on the next connect. Private ranges must stay allowed for the fixture, so the plain D3 rules would not catch this.
- **tool-orchestrator**:
  - installs the guard at setup (independent of the import flag, because existing external records reconnect through the watcher);
  - the adapter's `registerTool` sends `tool.external` tools to `registerDiscoveredExternalTool`: per-tool D6 validation (invalid tools skipped with a warn; the AI SDK `jsonSchema` wrapper is unwrapped first), then `upsertExternalToolRow`. Registered rows publish `tool.registered.v2` (trigger `discovery`); updated rows invalidate the gateway cache and publish `tool.updated.v2` with field changes via the new `ToolEventPublisher.publishFieldChanges`.
- **Execution fix, found in this item**: `ToolGateway.executeMcp` called `client.callTool({name: canonicalName, _meta: {userId, userRoles, modelId, correlationId, sessionId}})`.
  - For external rows the canonical name is `<server>.<tool>`, so every call would have used the wrong name.
  - `_meta` would have sent internal user ids, roles and correlation/session ids to a third party.
  - External rows are now called with `{name: sourceMetadata.external.remoteName, arguments}` only. Bit tools are unchanged (existing test).

**Tests**:
- `client-manager-external.test.ts`, 19 tests with the BL-005 fixture over real HTTP and the real SDK client. Coverage:
  - lenient listing including the SDK-rejected schema;
  - bearer reference resolved but never stored resolved;
  - connection refused, timeout (hanging server) and protocol (bad server) classification;
  - guard first (denied target never contacted), fail closed without a guard;
  - redirect refused (fixture redirect mode);
  - `connectServer` with filter, roles and tags, and no resources or prompts;
  - guard on every connect, where a later denial stops the connection without retries;
  - redirect without retries;
  - unchanged Bit signatures;
  - the fetch wrapper and the classifier.
- `registry-watcher-external.test.ts` (1).
- `connect-guard.test.ts` (6): Bit name, `*.bitbrat.local`, rebinding to a Bit IP and to loopback between connects, cache, and empty allowlist.
- `external-tool-rows.test.ts` (6): the real `ToolRegistry` over `FakeDocumentStore`.
- `external-adapter.test.ts` (4): real `McpClientManager`, fixture and adapter. Covers rows, provenance, the invalid tool skipped, no events on an unchanged reconnect, a role change → update and field-change event, another origin never overwritten, and the Bit path unchanged.
- An external case in `mcp-execution.test.ts`: remote name, no `_meta`.

**Validation**: `tsc --noEmit` clean; eslint clean on changed files; jest `src/common src/apps/tool-orchestrator-service src/apps/__tests__ src/services/llm-bot src/types tools/fixtures`: 135 suites passed (15 skipped), 1758 tests passed, 141 skipped (pre-existing skips).

**Commit**: `sprint(sprint-72-5vrcoa): support external MCP servers in the client and registry adapter`.

## REQ-016 – BL-019 api-gateway hardening
**Timestamp**: 2026-12-04T15:17:23Z – 2026-12-04T15:22:55Z
**Context**: LLM progress within REQ-010. BL-019 `todo → in-progress → done`.

**Changes** (D15):
- `src/types/events.ts`: `IngressPrincipal {uid, authenticated, permissions, injected}` and an optional `Ingress.principal` (additive).
- `src/services/api-gateway/auth.ts`:
  - `AuthService.authenticate(token)` returns `{uid, permissions}` with the token row's own `permissions` (cached together, the cache timer is `unref`'d). An unknown, expired or **ownerless** token is rejected. `validateToken` now delegates to it.
  - `getUserPermissions` is **removed**, taking with it both the `data->>'uid'` lookup and the `brat-dev-mcp:`/`dev-tools:` prefix auto-grant.
  - `devAutoGrantPermissions(connectionUserId)` returns only `event:inject`, only for those prefixes.
- **Pre-existing bug fixed (found while hardening)**: the token stores read the owner from `uid || user_id`, but `brat seed` (`postgres-seed-writer.ts:292`) writes `userId`, which is what all four staging tokens have (BL-001). Those tokens therefore never validated: with anonymous WS on, they silently became `anonymous`; with it off, they got 401. The read now also accepts `userId`, in all three places.
  - **Staging effect** (to confirm in the BL-017 deploy plan): connections with a seeded token become authenticated as their seeded owner, still with no permissions. Display ids and reply routing don't change, because `?userId=` still sets the connection id.
- `src/services/api-gateway/principal.ts` (new): `resolveConnection()` separates the **principal** (token owner and the token's permissions; anonymous gets none) from the **connection id**.
  - `?userId=brat-chat:*|brat-dev-mcp:*` sets only the connection id.
  - With `API_GATEWAY_DEV_AUTO_GRANT`, the dev ids get `event:inject` added; never `mcp:import`.
  - It returns null (→ 401) when there's no valid token and anonymous connections are off.
  - Also: `framePrincipal` and `ANONYMOUS_PRINCIPAL`.
- `src/apps/api-gateway.ts`:
  - the upgrade uses `resolveConnection` and passes the principal to the connection; the log is `api_gateway.auth.connection_resolved`;
  - `devAutoGrant` is read from `API_GATEWAY_DEV_AUTO_GRANT` with a default of false (not an `architecture.yaml` key; the BL-003 source guard re-run passes);
  - error frames come from `buildErrorFrame()` (new `error-frame.ts`) and **echo `metadata.id`** when the frame parsed.
- `src/services/api-gateway/ingress.ts`: `handleMessage(userId, data, principal)` (defaults to anonymous).
  - Plain frames stamp `ingress.principal` with `injected: false`; anything in the client payload is ignored for authorization.
  - `event.inject.v2` requires `event:inject` from the principal and `principal.authenticated` (instead of the `'anonymous'` string), waived only when `IngressManager` is constructed with `devAutoGrant`.
  - The injected ingress always carries the gateway principal with `injected: true`; a client-supplied `ingress.principal` is dropped. The audit log includes the principal.
- `env/local/api-gateway.yaml`: `API_GATEWAY_DEV_AUTO_GRANT: true` with a local-only note. The worktree's staging overlay doesn't set it (checked).
- `tools/brat/src/dev-mcp/api-gateway-client.ts`: a correlated `chat.error` frame rejects the matching pending request with the gateway's message, instead of resolving it as a response.

**Tests**:
- `gateway-hardening.test.ts` (24):
  - `authenticate`: seeded `userId`, the token's own permissions, `user_id`; unknown, ownerless, expired and empty tokens rejected; `getUserPermissions` gone; dev grant never yields `mcp:import`.
  - The REQ-004 sequences: anonymous + `?userId=brat-dev-mcp:x` → no permissions; token + override → the token owner and the token's permissions; prefix rules; 401 without anonymous; dev grant only for dev ids.
  - Ingress stamping: a payload principal is ignored; anonymous is the default; REQ-004 end to end (resolve → inject rejected, nothing published); an unauthenticated principal with `event:inject` is denied without the dev grant; token inject → `injected: true` with a client principal ignored; the dev grant allows inject locally.
  - Error-frame echo.
- `ingress-security.test.ts`: 18 calls ported from permission arrays to principals; unchanged expectations still pass.
- `api-gateway-client.test.ts`: +1 for a correlated error-frame rejection.

**Validation**: `tsc --noEmit` clean; eslint clean on changed files; jest `src/apps/__tests__ src/services/api-gateway tools/brat/src/dev-mcp` (excluding `agent-dev-e2e`, which provisions real contexts): 35 suites passed (13 skipped), 457 tests passed, 127 skipped. The BL-003 env-key guard passes 27/27.

**Commit**: `sprint(sprint-72-5vrcoa): harden api-gateway permissions and stamp the principal`.

**Test residue (cleaned)**: the dev-mcp run provisioned an agent-dev context entry. The likely sources are `agent-dev-context-manager.test.ts` and `environment-validation.test.ts`; `--testPathIgnorePatterns agent-dev-e2e` doesn't exclude them. It left three things: `.brat/ephemeral-contexts.yaml` modified, and the git-ignored `env/agent-dev-1796397706958-7168fbbd/` and `infrastructure/docker-compose/docker-compose.agent-dev-1796397706958-7168fbbd.yaml`. No containers were created (`docker ps -a` shows none). I restored the tracked file with `git checkout --` and removed the two ignored paths after inspecting them. Later dev-mcp runs exclude `agent-dev|environment-validation` (Sprint 70 FOLLOW-006 pattern).

## REQ-017 – BL-020 import routing rule
**Timestamp**: 2026-12-04T15:23:30Z – 2026-12-04T15:25:32Z
**Context**: LLM progress within REQ-010. BL-020 `todo → in-progress → done`.

**Changes** (`tools/brat/src/seeding/seed-data-definitions.ts`):
- `getMcpImportRequestRule()`: rule `mcp-import-request`, enabled, priority 5. Logic: `type == 'mcp.import.requested.v1'` AND `routing.stage == 'initial'`. Routing stage `reaction`, with one slip step `{v:'1', id:'tool-orchestrator', nextTopic:'internal.mcp.import.requested.v1', attributes:{origin:'event-router'}, maxAttempts:1}` and empty enrichments. It is seeded first in `getInitialRoutingRules` (Postgres and Firestore seed writers). The priority holds against BL-001's staging audit, where the lowest priority in use is 10.
- `routingRuleRowData()`: the exact `routing_rules.data` shape the seed writer stores.
- `mcpImportRuleUpsertSql()` gives `{upsert, remove}` for an **existing** environment: a single-row `INSERT … ON CONFLICT (id) DO UPDATE` for this rule only (never a full `brat seed`), and `DELETE … WHERE id = 'mcp-import-request'`. This is the BL-017 staging step (after confirmation) and the BL-014 doc procedure.
- Not changed: the legacy Firestore `brat setup` rule list (`tools/brat/src/cli/setup.ts`, whose test pins 4 rules). The AC targets the seed definitions; Firestore is deprecated.

**Seed detail found**: the seeded `contextualization-reaction-bot` (priority 10) matches `@<bot>` mentions at **any** stage. The staging copy was edited to require stage `contextualization`. Import events carry no `message`, and priority 5 wins anyway (tested).

**Tests**: `src/services/routing/__tests__/mcp-import-rule.test.ts` (6) runs the full seeded set through the real `DocumentStoreRuleLoader` (validation and sort) and `RouterEngine`. Coverage:
- the rule sorts first, priority 5, below all others;
- an initial import → `tool-orchestrator` on `internal.mcp.import.requested.v1`, stage `reaction`, `maxAttempts` 1, with payload and `ingress.principal` preserved;
- chat unchanged: a plain message → `initial-contextualization` with its four steps; a mention → `contextualization-reaction-bot`;
- an import whose payload mentions the bot still → tool-orchestrator;
- no match outside stage `initial`;
- the upsert SQL round-trips the seeded row data, and the remove SQL.

**Validation**: jest routing, seeding and setup: 10 suites, 42 passed after the fix (the first run had 1 failure, from the wrong test assumption above); eslint and tsc clean.

**Commit**: `sprint(sprint-72-5vrcoa): seed the mcp-import-request routing rule`.

## REQ-018 – BL-007 import handler in tool-orchestrator
**Timestamp**: 2026-12-04T15:25:45Z – 2026-12-04T15:35:05Z
**Context**: LLM progress within REQ-010. BL-007 `todo → in-progress → done`.

**Changes**:
- **`modules/import/mcp-import-handler.ts`** (new): `McpImportHandler`, dependency-injected.
  - Processing order: guard (`INVALID_REQUEST`; a delivery without a valid envelope is ignored, since there's no egress to answer) → expiry on `ingress.ingressAt` (`EXPIRED`; an unparseable time also expires) → authorization on `ingress.principal`, which must be authenticated, not injected and have `mcp:import` (`FORBIDDEN` with the reason) → dedupe on correlationId (in-memory, 10 min, at most 1000 ids) → per-server serialization (promise chain per name) → policy (BL-004, with D3 options shared with the connect guard) → `connectAndDiscover` bounded by `MCP_IMPORT_TIMEOUT_MS`. Connect errors map to codes: `connection`/`protocol` → `CONNECTION_FAILED`, `timeout` → `TIMEOUT`, `url-not-allowed` → the guard's code or `URL_NOT_ALLOWED`.
  - Then `selectTools` (D6), row upserts with import provenance, and the `service_registry` record.
  - **The record is written only after every row has succeeded.** On a store failure, rows this request created are deleted (rollback). If every tool conflicts → `NAME_CONFLICT`.
  - Record fields: `{kind:'external', transport:'sse', url, status:'active', toolFilter: imported names, requestedToolFilter, requiredRoles, env: {Authorization:'Bearer ${REF}'} or {}, discoverySource, correlationId, createdAt, updatedAt, lastImport{correlationId, requestedBy, at, outcome}}`.
    - `env` is always written: the store merge is shallow, so omitting it would keep an old value.
    - `toolFilter` holds exactly the imported names, so a reconnect never picks up new or invalid server tools. Together with `autoUpdate: false`, the imported set changes only through a re-import.
  - After commit, all best-effort: `tool.registered.v2` per new row (trigger `import`, the request's correlationId), `tool.updated.v2` with field changes for refreshed rows, cache invalidation, the live `connectServer` with the record config, and `loadToolsFromRegistry`.
  - A re-import of an unchanged tool is reported as `skipped` with reason `UNCHANGED` (new `ToolSkipCode`), so the summary matches the list.
  - **Outcome event**: the request's `v`, correlationId, traceId, ingress, identity, egress and routing; type `mcp.import.completed.v1` or `.failed.v1`; the D1 payload (no `text` field); an `mcp.import.result` annotation with `id`, `source`, `createdAt` and `label`. A notification copy goes to `internal.mcp.import.{completed,failed}.v1` (fail-open, bounded), then `reply` → `next(event, 'OK')`.
  - Audit logs `mcp_import.received`/`.completed`/`.failed` carry correlationId, serverName and requestedBy (tested: no secret value in any log).
- **`tool-orchestrator-service.ts`**:
  - `subscribeMcpImport()`: only with `tool.external.import.enabled`; `{destination: internal.mcp.import.requested.v1, queue: 'tool-orchestrator', ack: 'explicit'}`; try/catch/finally `ctx.ack()`, covered by the existing on-message ack source guard.
  - `createMcpImportHandler()` wiring:
    - service_registry read through the document store; write through `mcpServerStore.upsert`;
    - `McpClientManager`, `ToolRegistry`, `ToolEventPublisher` and ToolGateway invalidation;
    - notifications via `createMessagePublisher` + `busAttrsFromEvent`;
    - reply via `next(event, 'OK')`;
    - settings from `tool-lifecycle-config`.
  - `createConnectTargetOptions()` is shared by the guard and the handler. `connect-guard.ts` gains `createConnectTargetOptionsProvider`.
  - **The `tool.import` stub is removed** (it only threw "not yet implemented").
- `modules/import/__fixtures__/import-harness.ts`: shared harness with the real fixture over HTTP, the real McpClientManager and ToolRegistry, policy DNS faked for `fixture.test` with the transport pointed at loopback (D3 always denies loopback), and bus capture. It lives in `__fixtures__` because jest's default `testMatch` runs every file under `__tests__`.

**Tests**:
- `mcp-import-handler.test.ts` (28):
  - happy path: rows, record, events, live connection, reload, and the reply and notification shape;
  - audit logs with no secret;
  - notification failure still replies;
  - restart reconnect with no duplicates and no self rows;
  - failures: `INVALID_REQUEST`, `UNSUPPORTED_TRANSPORT`, `URL_NOT_ALLOWED` (not allowlisted, a Bit host, redirect), `SECRET_NOT_FOUND`, `CONNECTION_FAILED` (DNS, 401), `NO_TOOLS_MATCHED`, `NAME_CONFLICT` (Bit record unchanged), `TIMEOUT` (hanging server), `TOO_MANY_TOOLS`, `INTERNAL_ERROR` (record write fails → rows rolled back);
  - `EXPIRED` ×2 and `FORBIDDEN` ×4 (no `mcp:import`, anonymous, injected, no principal), each with no fixture contact and nothing written;
  - every failure checks no rows, no record, no client and no reconnect timer;
  - invalid envelope ignored;
  - dedupe; serialization in both orders (at most 1 in flight).
  - 12 of the 14 D1 codes are reached on the import path. `NOT_FOUND` and `NOT_EXTERNAL` belong to the removal path and are delivered and tested in BL-008 (a test pins this split).
- `mcp-import-chain.test.ts` (2): IngressManager (plain frame, principal) → RouterEngine with the seeded rules → handler → `next()` fallback → EgressManager → WebSocket frame. The frame has `metadata.id` = correlationId and a full completed payload. ToolGateway.execute(`mcp:ext-fixture/echo`) then delivers `text` to the fixture and records a metric with origin `ext-fixture`. The REQ-004 principal gets a `FORBIDDEN` frame and nothing is imported.
- `mcp-import-service.test.ts` (6): flag off → no subscription; flag on → subscription shape; ack on success and on throw; reply → `next(event, 'OK')`; no served tool name contains "import"; a source guard against an import `registerTool`.

**Validation**: `tsc --noEmit` clean; eslint clean on changed files; jest `src/apps src/common src/services src/types tools/fixtures`: 297 suites passed (23 skipped), 3473 tests passed, 215 skipped, 42 todo (pre-existing); no repository residue.

**Commit**: `sprint(sprint-72-5vrcoa): add the external MCP import handler to tool-orchestrator`.

## REQ-019 – BL-008 re-import refresh and removal
**Timestamp**: 2026-12-04T15:35:30Z – 2026-12-04T15:39:07Z
**Context**: LLM progress within REQ-010. BL-008 `todo → in-progress → done`.

**Changes** (D9):
- **Re-import** (handler `importServer`, existing external record): after the record commit, the server's external rows whose `remoteName` isn't in the new imported set are deleted. The reason is `no longer offered by the server` or `excluded by the new toolFilter or no longer valid`, and they're reported as `removed`. Changed rows are `updated`, with the changed fields in `reason` and a field-change `tool.updated.v2` (BL-007). The record's `toolFilter`, `requestedToolFilter`, `requiredRoles`, `env` and `lastImport` are replaced, and `removedAt` is cleared, so a re-import after a removal reactivates the server. A failed delete is reported as `skipped` `REMOVE_FAILED` and logged.
- **`action: 'remove'`** (`removeServer`):
  - `NOT_FOUND` when there's no record. `NOT_EXTERNAL` when the record isn't `kind: 'external'` (Bits, manual records such as `Tavily`, tool-orchestrator's own).
  - Otherwise every external row of the server is deleted, the record is marked `status: 'inactive'` with `removedAt` and `lastImport{action:'remove'}` (kept for audit), the client is disconnected, the cache invalidated and tools reloaded. The reply is `completed` with `summary.removed`.
  - Removal needs the same authorization as import.
- **`tool.removed.v2`** comes from the Sprint 71 registry removal observer: `ToolRemovalContext.trigger` gains `'import'` and an optional `correlationId`, which `ToolRegistry.deleteTool` now forwards. tool-orchestrator's `handleToolRemoved` accepts both, so each removed row publishes once, with trigger `import` and the request's correlationId.
- Service wiring: `listExternalRows` (`queryToolsByNamespaces(['external'])` filtered by origin and external provenance) and `disconnectServer`. The harness mirrors this, including the removal observer.

**Tests** (`mcp-import-refresh-remove.test.ts`, 9). After **every** test, the seeded Bit rows (`utility`) are compared byte for byte with their state before it, so no path touches Bit rows. Coverage:
- a narrower filter + role change → echo `updated` (roles), add/tool_1 `removed`, `tool.removed.v2` ×2 (trigger `import`, `corr-2`), a field-change `tool.updated.v2`, and an updated record;
- a tool the server dropped is removed;
- an unchanged re-import → `UNCHANGED` and no events;
- `remove`: all rows deleted, client disconnected, record inactive with `removedAt`, completed with `summary.removed`, one `tool.removed.v2` per row;
- a re-import after removal reactivates the record;
- `NOT_FOUND` (unknown) and `NOT_EXTERNAL` (Bit record, tool-orchestrator's record), with rows and records unchanged;
- removal requires `mcp:import`.
- All 14 D1 codes are now reached in tests.

**Validation**: jest tool-orchestrator suites + ack guard: 48 passed (2 skipped), 676 tests passed, 15 skipped; eslint and tsc clean.

**Commit**: `sprint(sprint-72-5vrcoa): add re-import refresh and removal of external servers`.

## REQ-020 – BL-009 external server liveness probe
**Timestamp**: 2026-12-04T15:39:14Z – 2026-12-04T15:43:03Z
**Context**: LLM progress within REQ-010. BL-009 `todo → in-progress → done`.

**Changes** (D10):
- **`tool-status-policy.ts`**:
  - a new marker `DEGRADED_BY_EXTERNAL_UNREACHABLE`;
  - `StatusTransitionTrigger` gains `external.unreachable` and `external.recovered`;
  - two transitions: `active → degraded` on `external.unreachable`, and `degraded → active` on `external.recovered`, which requires that marker, so recovery undoes only the probe's own work;
  - `lifecycleForDegradation` takes an optional `by` (default `heartbeat.timeout`, unchanged for Sprint 71 callers);
  - the degraded execution warning names the probes when no reason is stored.
  - Heartbeats can't recover a probe-degraded tool, and the probe can't recover a heartbeat-degraded one (tested).
- **`modules/import/external-server-probe.ts`** (new): `ExternalServerProbe`, dependency-injected.
  - `start()` is a no-op when the interval is 0; the timer is `unref`'d; `stop()` clears it.
  - `runOnce()` is skipped while a round is in progress (no overlap) and forgets servers that are no longer listed.
  - For each active external server: MCP ping (5 s). On failure, one `reconnect` (disconnect + `connectServer`, which re-runs the D3 guard), then ping again. A refused reconnect counts as unreachable.
  - At `failures >= EXTERNAL_MCP_PROBE_FAILURES` it degrades only the rows allowed by `canTransition(…, 'external.unreachable')` (status active), writing a complete lifecycle object and keeping other fields such as `instanceId`. It reports one `ToolTransitionBatch`, which publishes `tool.updated.v2` per tool and invalidates the gateway cache, and does so only once per outage.
  - On the first success it recovers rows with that marker. The rows' markers are the source of truth, so recovery also works after an orchestrator restart. Deprecated, disabled, other-server and Bit rows never change.
- **tool-orchestrator**:
  - `startExternalProbe()` runs when the import subscription is on (the same flag).
  - Wiring: settings from `tool-lifecycle-config`; `listServers` = `service_registry` records with `kind == 'external'` and not inactive; `ping` = `client.ping({timeout})`; `reconnect` through `McpClientManager`; `updateRow` = `ToolRegistry.updateTool`; transitions via the existing `handleToolTransitions`.
  - `close()` stops the probe. `listExternalRows()` is now a shared method.

**Tests**:
- `external-server-probe.test.ts` (10): interval 0 disables; the timer drives rounds and `stop()` halts them; 2 failures change nothing and the 3rd degrades exactly the active rows (deprecated, disabled, other-server and Bit rows are byte-identical), with one batch and a reconnect attempted on each failed ping; a 4th failure doesn't re-degrade; recovery restores exactly the `external.unreachable` rows (a heartbeat-degraded row is untouched); reconnect-then-ping succeeds; a refused reconnect counts as a failure; recovery after a restart; no overlap; removed servers forgotten; policy transitions; the degraded warning.
- `mcp-import-service.test.ts` +1: the probe starts by default, `EXTERNAL_MCP_PROBE_INTERVAL_MS=0` disables it, and `close()` stops it.

**Validation**: jest tool-orchestrator suites + ack guard: 49 passed (2 skipped), 687 tests passed, 15 skipped; eslint and tsc clean.

**Commit**: `sprint(sprint-72-5vrcoa): add the liveness probe for imported external servers`.

## REQ-021 – BL-011 brat tool import and the shared gateway import-request helper
**Timestamp**: 2026-12-04T15:43:08Z – 2026-12-04T15:46:35Z
**Context**: LLM progress within REQ-010. BL-011 `todo → in-progress → done` (P0 since REQ-008).

**Changes**:
- **`tools/brat/src/business/mcp-import-request.ts`** (new, shared with BL-012):
  - `buildImportPayload` builds and validates a D1 payload with the BL-002 validator, so an invalid request never leaves the client. A removal carries only `serverName`. `client.source` and `version` are set.
  - `splitList`.
  - `resolveImportToken`: `--token` > `BITBRAT_API_TOKEN` > `.bitbrat.json` (`apiToken|token`) > `DEV_MCP_AUTH_TOKEN` / `BITBRAT_AUTH_TOKEN`. It returns the source name; the value is never logged.
  - `sendMcpImportRequest`: connects an injected client; sends a **plain frame** `{type:'mcp.import.requested.v1', payload, metadata:{id}}` (never `event.inject.v2`); waits (default 45 s) unless `wait: false`; parses the reply payload with the BL-002 guards after dropping api-gateway's added `channel` key; always disconnects.
    - Results: `completed` / `failed` / `sent` / `timeout` (with the hint: flag off, routing rule missing, check `mcp_import.received`) / `rejected` (a correlated gateway error frame, BL-019, or an unexpected reply).
  - `formatImportResult`: a summary line, a per-tool table and the correlationId.
- **`tools/brat/src/oclif-commands/tool/import.ts`** (new): `brat tool import <serverName>`.
  - Extends `BratCommand` with `...baseFlags`. Flags: `--url`, `--transport`, `--filter`, `--required-roles`, `--secret-ref`, `--remove`, `--wait`/`--no-wait`, `--timeout`, `--token`, `--json`.
  - The gateway URL comes from the resolved execution context (`this.context.runtime.gateway.url`), via the same ContextResolver as `brat chat`, with no direct bus access.
  - Exits 1 on failed, timeout or rejected. `--url` is required unless `--remove`; a bad request exits 2.
  - Uses `this.log` and `this.logger` only, with a `createClient` test seam.
  - `package.json` oclif topics gain `tool`.
- **Test location**: `jest.config.js` ignores `/tools/brat/src/oclif-commands/`, so the command test lives in `tools/brat/src/business/tool-import-command.test.ts` to actually run.

**Tests**:
- `mcp-import-request.test.ts` (18): payload building and validation, list splitting, all 6 token-order cases (temp `.bitbrat.json`), plain frame and type, wait/no-wait, the timeout hint, a correlated error → rejected, an unexpected reply, disconnect always, result formatting.
  - **End to end with the real `ApiGatewayClient`** against a local `ws` server: the reply is correlated by `metadata.id`, the bearer header is sent, and a `chat.error` with the same id → rejected.
- `tool-import-command.test.ts` (11): `BratCommand` and flags, payload and context gateway URL and token, `BITBRAT_API_TOKEN` fallback, removal without `--url`, `--url` required, an invalid request rejected before connecting, exit 1 on failed and on timeout (hint shown), `--json`, `--no-wait`, no `console.log`.

**Validation**: `npm run build` OK; `brat tool import --help` lists the command (oclif discovery from dist); eslint and tsc clean; jest 29/29.

**Commit**: `sprint(sprint-72-5vrcoa): add brat tool import over api-gateway`.

## REQ-022 – BL-012 dev MCP mcp.import; dev MCP gateway URL resolution
**Timestamp**: 2026-12-04T15:46:57Z – 2026-12-04T15:49:24Z
**Context**: LLM progress within REQ-010. BL-012 `todo → in-progress → done` (P0 since REQ-008).

**Changes**:
- **`tools/brat/src/dev-mcp/tools/messaging.ts`**:
  - `resolveGatewayUrl(contextName)`: agent-dev contexts keep `ws://localhost:3008` (unchanged); every other context resolves through `ContextResolver(findRepoRoot()).resolve(name).runtime.gateway.url`, as `brat chat` does.
  - `local` falls back to `ws://localhost:3008` if resolution fails; other contexts get a clear error that includes the cause.
  - `getOrCreateClient` uses it, so **staging no longer throws "Gateway URL not configured"** (REQ-004 issue 5). There's a test seam, `setGatewayUrlResolver`.
  - The `brat-dev-mcp:chat` comment now says the id is display/routing only (D15).
- **`tools/brat/src/dev-mcp/tools/mcp-import.ts`** (new): the Zod `ToolDefinition` `mcp.import`.
  - Arguments: `context`, `serverName`, `url`, `transport`, `toolFilter`, `requiredRoles`, `secretRef`, `action`, `waitForCompletion` (default true), `timeoutMs`.
  - It uses the BL-011 helper with `client.source: 'dev-mcp-tool'`, the context gateway URL, the D11 token order without a flag, and a dedicated connection id `brat-dev-mcp:mcp-import` (display/routing only).
  - It returns the formatted summary plus JSON, or `isError` with the failure code and message, the timeout hint or the rejection; with `waitForCompletion: false` it returns the correlationId.
  - Logs go to **stderr only**, because stdout carries the dev MCP stdio protocol.
  - Test seam: `setMcpImportClientFactory`.
- **`server.ts`**: registers `mcpImportTools`; the registration log counts `mcpImport` in the total.

**Tests**:
- `__tests__/tools/mcp-import.test.ts` (9):
  - URL resolution: staging via the resolver, agent-dev unchanged with no resolver call, local fallback and a clear error elsewhere;
  - the tool: argument schema and coercion, the payload/context URL/connection id/summary, a failure → `isError` with the code, no-wait → correlationId and a removal with only `serverName`, an invalid request with no connection, and a timeout hint.
- `request-handler.test.ts` +1: `mcp.import` appears in the dev MCP tool list next to `message.send` and `event.send`.

**Validation**: jest `tools/brat/src/dev-mcp` + `tools/brat/src/business` (excluding `agent-dev|environment-validation`): 32 suites passed (2 skipped), 616 tests passed, 21 skipped, including the existing `message.send` and `event.send` tests. No repository residue. eslint and tsc clean.

**Commit**: `sprint(sprint-72-5vrcoa): add the dev MCP mcp.import tool and context gateway URLs`.

## REQ-023 – BL-013 llm-bot refreshes its tool list on tool events v2
**Timestamp**: 2026-12-04T15:49:52Z – 2026-12-04T15:54:18Z
**Context**: LLM progress within REQ-010. BL-013 `todo → in-progress → done` (P1 since REQ-008).

**Changes** (D14):
- **`McpClientManager.refreshTools(server)`** (new; `discoverTools` is unchanged): it re-lists one connected server (lenient and filtered for external servers, strict `listTools` for Bits, as before) and registers every listed tool. It unregisters only the ids this server previously contributed that are no longer listed. Tools of other origins and the Bit's own internal tools are never touched.
  - If listing fails, nothing changes; it logs a warn and returns `{ok:false, error}`. A single failed registration keeps the previously known id.
  - It returns `{ok, total, added, removed}`.
- **`McpClientProfile`**: the capability gains `refreshTools()` for the provider connected through the gateway-URL path (tool-orchestrator or tool-gateway).
- **`src/common/mcp/tool-list-refresher.ts`** (new): `ToolListRefresher`, a trailing debounce (default 5 s) with at most one refresh per window. A notification during a refresh schedules exactly one more. A failure is logged at warn (`tool_refresh.failed_kept_previous`) and the previous list stays. `stop()` cancels.
- **`src/services/llm-bot/tool-refresh.ts`** (new): `wireToolListRefresh`.
  - Only with `tool.lifecycle.events.enabled`. It subscribes to `internal.tool.{registered,updated,removed}.v2` on the shared queue `llm-bot.tool-refresh` (one instance handles each event) with explicit ack in `finally`.
  - Valid `isToolLifecycleEventV2` events notify the refresher; anything else is ignored and acked.
  - `llm-bot-service.ts` wires it after the `internal.llmbot.v1` subscription, with `refresh = this.mcp.refreshTools()`, and stops it on shutdown.
- **BL-021 dependency**: each event has its own `idempotencyKey` (eventId), so Redis idempotency doesn't drop events 2..N of a batch.

**Tests**:
- `tool-list-refresher.test.ts` (4, fake timers): a burst of 10 → exactly one refresh at 5 s; a notification during a refresh → one more; failures → warn and later refreshes still run; `stop()`.
- `client-manager-refresh.test.ts` (4): BL-005 fixture over HTTP with llm-bot's `ToolRegistry` plus an internal tool. A new tool appears after refresh (available to the next request); a dropped tool is removed and only that one; a list failure keeps the previous list (warn); a not-connected server is reported.
- `llm-bot/__tests__/tool-refresh.test.ts` (4): off → no subscription; on → 3 subscriptions with queue and explicit ack; a burst of 4 events across topics → every delivery acked and exactly one re-list; a non-v2 delivery is ignored and acked.

**Validation**: eslint and tsc clean; the ack source guard passes. Jest `src tools/fixtures tools/brat/src/business` matched all of `tools/brat/src`: 429 suites passed (31 skipped), 5264 tests passed, 290 skipped, 42 todo, and **1 failure** in `tools/brat/src/dev-mcp/agent-dev-e2e.test.ts` ("stops agent-dev context": `docker compose … down` exited 1 against the local Docker setup).
- That failure is environmental and unrelated to Sprint 72 (no agent-dev code changed); agent-dev has been unreliable since Sprint 70. The test cleaned up after itself: no `.brat/ephemeral-contexts.yaml` change, no `env/agent-dev-*`, no compose file, no container. Later regression runs exclude `agent-dev`.

**Commit**: `sprint(sprint-72-5vrcoa): refresh llm-bot's tool list on tool lifecycle events v2`.

## REQ-024 – BL-014 documentation; BL-015 migration guide
**Timestamp**: 2026-12-04T15:54:48Z – 2026-12-04T16:01:50Z
**Context**: LLM progress within REQ-010. BL-014 and BL-015 `todo → in-progress → done` (planned commit unit BL-014+BL-015).

**BL-014 changes**:
- **`documentation/guides/external-mcp-import.md`** (new): what, how and why in the first paragraph; the flow diagram and per-step failures; enabling (flag, allowlist, settings, single-row routing-rule upsert via `mcpImportRuleUpsertSql()`, never a full seed); granting `mcp:import` by SQL (insert, add and revoke; the SHA-256 id; the 5-minute cache); importing via brat and dev MCP; names and exposed names; filters, roles and credentials by reference (no `_meta` to third parties); re-import and removal; liveness and statuses; every error code with a remedy; building a compatible server (Streamable HTTP, no redirects, name and schema rules, 16 KB, descriptions, the fixture as reference); rollback SQL; known limitations (no stdio, bus unauthenticated, the llm-bot refresh needs tool events, no auto-update).
- **`documentation/services/api-gateway.md`** (new): the D15 permission model (principal vs connection id, token-only permissions, owner keys, cache, client can't set the principal), frame types, error-frame ids, the `event:inject`/`mcp:import` table, and the local-only `API_GATEWAY_DEV_AUTO_GRANT`, including how to get `event:inject` for dev MCP `event.send` on staging.
- **`dev-mcp-messaging.md`**: the auto-grant statements are replaced (`event.send` security, "Where Permissions Come From", permission-error remedies, anonymous users, security model, audit log with principal).
- **`mcp-dev-tools-reference.md`**: "Read-only" replaced by an accurate "What Can Change State"; a new "Messaging and External MCP Import" section (per-context URL resolution and the staging fix, the `event.send` token requirement, `mcp.import` parameters, token, returns, examples); tool summary rows.
- **`tool-orchestrator.md`**: TOC; tool lifecycle events now v2 with import, external and field-change rows; a Sprint 71 limitation note about the llm-bot refresh; a new "External MCP Import (Sprint 72)" section (components, execution, restart, log keys); related docs.
- **`documentation/tools/brat.md`**: a `brat tool import` section.
- **`CLAUDE.md`**: dev MCP section mentions `mcp.import` and staging URL resolution, with an example and links; the security note now matches D15.
- `topic-catalog.md` was already updated in BL-021.
- **`planning/sprint-72-5vrcoa/README.md`** (new): deliverables, flags and settings, D1–D19, refinements recorded during implementation, testing, deployment effects, rollback.
- **`planning/sprint-72-5vrcoa/check-doc-links.js`**: a copy of Sprint 71's checker with Sprint 72 wording.
- **Editing incident (fixed before commit)**: a `String.replace` replacement containing `$` followed by a backtick (from the `…{0,40}$` regex inside backticks) inserted a second copy of `brat.md`'s head. I restored the file and redid the edit with a function replacer. I then audited every file changed this sprint (`git diff --numstat 48028894`, plus section-count checks on the catalog and `architecture.yaml`); nothing else was affected.

**BL-015**: **`documentation/guides/tool-lifecycle-migration.md`** (new) covers:
- enabling `ENABLE_BIT_LIFECYCLE_EVENTS`, `ENABLE_LIFECYCLE_TOOL_DISCOVERY` and heartbeat settings;
- `start()`/`close()` override rules (Sprint 70 LEARN-001, the `publishLifecycleStarted()` pattern, the existing source guard);
- local and staging test checks, with log keys checked against the code;
- the Sprint 71 flags;
- consuming tool events v2 (a v1 → v2 field map, new triggers, dedupe on `eventId`, the ack pattern, the reference consumer);
- moving off `internal.mcp.registration.v1`;
- the **deprecation timeline exactly as decided in REQ-008**: IP Phase 3 conditions, removal no earlier than 90 days after Sprint 72 merges, no date invented.
- It's linked from the tool-orchestrator guide, the import guide and the sprint README.
- Backlog note: BL-015 was marked `in-progress` at 15:58:49Z while BL-014 was still open, so WIP 1 was exceeded for about 1.5 min with only fact-gathering done. A later no-op entry from a failed revert (a YAML-unsafe reason; the helper now quotes such reasons) was removed, and the history entry says this.

**Validation**: `check-doc-links.js` over the 10 changed or new docs: **104 links checked, 0 broken**. Ten links in older sections were already broken at `48028894` (verified with `git show`) and are allowed: `dev-mcp-messaging.md` ×4, `tool-orchestrator.md` ×4, `topic-catalog.md` ×1, `CLAUDE.md` ×1. No forward allowances after BL-015.

**Commit**: `sprint(sprint-72-5vrcoa): document external MCP import, gateway permissions and the migration path`.

## REQ-025 – BL-016 validate_deliverable.sh
**Timestamp**: 2026-12-04T16:01:57Z – 2026-12-04T16:07:44Z
**Context**: LLM progress within REQ-010. BL-016 `todo → in-progress → done`.

**Change**: new `planning/sprint-72-5vrcoa/validate_deliverable.sh` (`--quick`, `--install`; base `48028894`), adapted from Sprint 71. Steps:
- dependencies; 24 artifacts;
- contract checks: import and tool-v2 constants and guards, `Ingress.principal`, topics in `architecture.yaml` and the catalog, v1 marked deprecated, three schemas compile, the flag default, no Sprint 72 env key in `architecture.yaml`, the seeded rule, the local dev grant, no uid/prefix permission lookup, the `tool.import` stub gone, the flag-gated subscription, remote-name execution, the no-redirect transport, backlog validity;
- docs checks and the link check;
- `npm run build`, `brat config validate`, `brat tool import --help`, ESLint on the TS files changed since base;
- targeted Sprint 72 suites (including the gateway hardening and chain tests);
- full `npx jest`;
- residue checks.
- It reports pass/fail/warning counts and exits non-zero on any failure.

**Runs**:
1. 75 passed, **2 failed**: residue. `tools/brat/src/dev-mcp/tools/agent-dev.test.ts` ("provision returns JSON response") calls the real `agent_dev.provision` handler, which scaffolds an auto-named context (`.brat/ephemeral-contexts.yaml` entry, `env/agent-dev-1796400233701-5bec25c8/`, a compose file; no containers). This is the residue source noted in Sprint 70 FOLLOW-006, not Sprint 72 code. I restored the tracked file with `git checkout --`, removed the two ignored paths after inspecting them, and added the suite to the full-run exclusions, which are documented in the script header.
2. **77 passed, 0 failed, 1 warning** (uncommitted `backlog.yaml`): full jest PASS, no residue.

Results are recorded in the new `verification-report.md`; it gets re-run at the closeout head (BL-018).

**Staging prep** (read-only, for BL-017):
- The staging context gateway resolves through ContextResolver auto-discovery (`ssh … docker ps --filter label=…api-gateway` → port **3003**). An intermittent SSH connect failure (seen several times today) makes discovery fall back to `fallbackPort: 3004`, which is wrong. That's pre-existing; follow-up candidate: retry the discovery or drop the fixed fallback for remote contexts. BL-017 retries on connection errors.
- `bitbrat-base:latest` on staging is a Node image (`CMD node`), so the fixture can run as `node /app/server.js` in it.
- Staging network: `bitbrat-staging-network`.
- `gcloud auth print-access-token` fails: the human must run `gcloud auth login` before any staging deploy (the pre-deploy hook needs it).

**Commit**: `sprint(sprint-72-5vrcoa): add the Sprint 72 deliverable validation script`.

## REQ-026 – BL-017 staging deploy plan confirmed
**Timestamp**: 2026-12-04T16:37:00Z
**Human** (answers to the confirmation questions, which named every effect): "Run the full plan (Recommended)"; end state: "Keep rule + flag, empty allowlist (Recommended)".

**Confirmed plan**:
1. The human runs `gcloud auth login` if the check fails.
2. In the worktree's `env/staging/tool-orchestrator.yaml` (untracked): `ENABLE_EXTERNAL_MCP_IMPORT: true`, `EXTERNAL_MCP_ALLOWED_HOSTS: ext-fixture:8080`, and a random test `EXTERNAL_MCP_FIXTURE_TOKEN`. Overlays reach every container.
3. `npm run brat -- bit deploy --all --loki --context staging` (about 9 min; recreates every container). This puts the gateway hardening, tool events v2, the llm-bot refresh, and import + probe live.
4. Single-row upsert of the `mcp-import-request` rule.
5. One test API token with `mcp:import`; the raw value lives only in a 0600 temp file outside the repo.
6. A temporary fixture container `ext-fixture` on `bitbrat-staging-network`.
7. S1–S13, including a tool-orchestrator restart, a fixture stop/start, the anonymous inject denial, and a chat that calls the imported tool.
8. Cleanup: ext-* servers, the fixture container, the test token. The end state keeps the rule and `ENABLE_EXTERNAL_MCP_IMPORT=true` with `EXTERNAL_MCP_ALLOWED_HOSTS` empty (deny all), and those values are copied to the main checkout at closeout.

## REQ-027 – BL-017 staging deploy (four attempts; a ~38-minute staging outage)
**Timestamp**: 2026-12-04T16:37:15Z – 2026-12-04T17:22:00Z
**Context**: LLM progress within REQ-026 (the approved plan, step 3). `gcloud auth` worked without a new login.

**Preparation** (local, untracked): `env/staging/tool-orchestrator.yaml` gained `ENABLE_EXTERNAL_MCP_IMPORT: true`, `EXTERNAL_MCP_ALLOWED_HOSTS: ext-fixture:8080` and a random `EXTERNAL_MCP_FIXTURE_TOKEN`. The test tokens (fixture token, E2E API token and its SHA-256) live in `/tmp/s72-e2e/` (0600, outside the repo); values are never printed.

**Attempts** (`npm run brat -- bit deploy --all --loki --context staging` from the worktree):
1. 16:37:15Z: failed immediately syncing hooks (rsync: `ssh: connect to host staging.bitbrat.lan port 22: Undefined error: 0`). Nothing changed on staging.
2. 16:37:56Z: with a process-scoped `ssh` wrapper on `PATH` (`ConnectionAttempts=5`, ControlMaster multiplexing; 15/15 test connects passed), it failed transferring the secure file. On macOS, `scp` calls `/usr/bin/ssh` directly and so bypassed the wrapper. Nothing changed on staging (26 containers still up). I added an `scp` wrapper (`-S` the ssh wrapper); 6/6 test copies passed.
3. 16:38:37Z: the build ran and compose stopped every staging container (exit 137 / 0 between about 16:41 and 16:45Z). The local process then **hung** with no further output until the 40-minute background limit killed it (17:18Z). The cause was almost certainly a dead multiplexed SSH master: the next command printed `mux_client_request_session: read from master failed: Broken pipe`. **Result: staging was down**, with all 27 containers exited and no compose process left on the host.
4. 17:19:58Z: I removed multiplexing from the wrapper (now `ConnectionAttempts=5`, `ServerAliveInterval=15`, `ServerAliveCountMax=8`; 8/8 connects) and re-ran the approved deploy at once. **19 succeeded, 0 failed**, 17:21:09Z (images cached from attempt 3). All 26 service containers were recreated at 17:20:47Z and are healthy; `bitbrat-base` exits by design, as before. api-gateway `/health` 200.

**Outage**: staging services were down from about 16:41–16:45Z until 17:20:47Z, **about 36–40 minutes**, caused by my SSH multiplexing workaround hanging the deploy between `stop` and `up`. Lessons for later sprints:
- don't multiplex SSH under `brat bit deploy`;
- run long deploys under a watchdog that alerts on a stall instead of waiting for the background limit;
- the root cause is the intermittent SSH connect failure from this workstation.

**Verified live after deploy 4**:
- tool-orchestrator logs `tool_orchestrator.mcp_import.subscribed` and `external_probe.started`;
- llm-bot logs `llm_bot.tool_refresh.subscribed`;
- tool-orchestrator env `ENABLE_EXTERNAL_MCP_IMPORT=true`, `EXTERNAL_MCP_ALLOWED_HOSTS=ext-fixture:8080`;
- api-gateway `API_GATEWAY_DEV_AUTO_GRANT` unset.

## REQ-028 – BL-017 setup, S1, and three defects found by S1
**Timestamp**: 2026-12-04T17:22:00Z – 2026-12-04T17:35:00Z
**Context**: LLM progress within REQ-026 (approved plan, steps 4–7).

**Setup (plan steps 4–6)**:
- `mcp-import-request` rule upserted (single row, priority 5, reaction, `internal.mcp.import.requested.v1`); 12 rules now.
- Test token row `sprint72-e2e` with `["mcp:import"]` (hash only in `api_tokens`; the raw value in `/tmp/s72-e2e/api-token`, 0600).
- Fixture container `ext-fixture` (image `bitbrat-base`, `bitbrat-staging-network`, label `sprint72-e2e=temporary`, port 8080, tools echo/add/fail/tool_1, bearer auth) is reachable from tool-orchestrator.

**Network finding**: the workstation's `node` cannot open connections to LAN hosts (`EHOSTUNREACH`), while `/usr/bin/curl` and `/usr/bin/ssh` can (likely macOS Local Network privacy for the node binary). The staging sshd prohibits port forwarding. The E2E client therefore runs inside a throwaway container on `bitbrat-staging-network` (the tool-orchestrator image's node, the branch's compiled `dist` mounted read-only, tokens through a 0600 env file in `/tmp/s72-e2e-run/` on the host, deleted at cleanup). `planning/sprint-72-5vrcoa/staging-e2e.js` (new) drives the same compiled helper and `ApiGatewayClient` that `brat tool import` and `mcp.import` use; `E2E_ROOT` points it at the mounted `dist`.

**Defect 1 (BL-011)**: with an unreachable gateway, `brat tool import` crashed on an unhandled `'error'` event from `ApiGatewayClient`. Fix: the helper registers an error listener and returns `rejected` with the gateway URL when `connect()` fails. A test covers it. Also added: `brat tool import --gateway-url` (explicit gateway when context discovery fails or from inside the network), and a test plus a docs line.

**S1** (17:26:02Z, the real `brat tool import ext-fixture --url http://ext-fixture:8080/mcp --secret-ref EXTERNAL_MCP_FIXTURE_TOKEN --filter echo,add,fail --gateway-url ws://api-gateway:3000/ws/v1`, run in the container): tool-orchestrator `mcp_import.received` → `mcp_import.completed` (correlationId `76475829-…`; registered 3, skipped 1 (`tool_1`, not in the filter); `requestedBy.principal` `sprint72-e2e`). Read-only checks:
- rows `mcp:ext-fixture/{add,echo,fail}`: `active`, namespaces `["external"]`, `sourceMetadata.mcpServer.name` `ext-fixture`;
- record `service_registry/ext-fixture`: kind `external`, toolFilter `[echo, add, fail]`, `env` holds the `${EXTERNAL_MCP_FIXTURE_TOKEN}` reference only, `lastImport.outcome` `completed`;
- bus: `internal.mcp.import.{requested,completed}.v1` 1 each, `internal.tool.registered.v2` 3; v1 tool subjects unchanged (deprecated.v1 479, updated.v1 695);
- 262 tools (259 + 3), 0 attributed to tool-orchestrator.

**Defect 2 (BL-006)**: `echo` and `add` showed `importedVia: discovery`, and tool-orchestrator published `tool.updated.v2` (trigger discovery) for them on each connect. Cause: `upsertExternalToolRow` compared the stored inputSchema with `JSON.stringify`, and PostgreSQL JSONB returns keys in its own order (`type, required, properties`), so every schema with `required` looked changed (`fail` has none and stayed unchanged). Every reconnect (probe recovery, restart, watcher) would publish spurious updates, overwrite the import provenance and make llm-bot refresh. Fix: key-order-insensitive comparison (array order kept). Tests cover a JSONB-ordered stored schema (unchanged, provenance kept) and a reordered `required` array (still a change).

**Defect 3 (BL-007)**: 4.5 s after the import, the registry watcher saw the new record and restarted the connection the handler had just opened (`mcp.client_manager.restarting`). Cause: the handler's live connect config lacked the record's `status: 'active'`, so the connection signatures differed. Fix: the live connect carries `status: 'active'`. A test replays the stored record as the watcher does and asserts the same client and no restart (it failed before the fix).

**Next**: redeploy only tool-orchestrator from the branch (within REQ-026: this branch deployed for the E2E; S6 restarts tool-orchestrator anyway) so S2–S13 run on the fixed code, under a stall watchdog (REQ-027 lesson). The three S1 rows keep their current provenance; S3 (re-import) rewrites it.

## REQ-029 – BL-017 redeploy of the S1 fixes, S2–S13, cleanup
**Timestamp**: 2026-12-04T17:31:00Z – 2026-12-04T17:55:00Z
**Context**: LLM progress within REQ-026 (approved plan, steps 3, 7 and 8).

**Redeploy** (to run S2–S13 on the fixed code, `139b4ff6`):
- `brat bit deploy tool-orchestrator --loki --context staging` failed before touching staging: for remote contexts the single-service path hands its local temp compose path to the remote compose. This is a pre-existing brat bug, recorded as a follow-up.
- I then re-ran the approved `bit deploy --all --loki --context staging` (same branch, same purpose; non-multiplexed SSH; a watchdog alerting after 120 s without output). Result: 19 succeeded, 0 failed. Containers were stopped one by one from 17:34:50Z (most hit the 10 s grace, exit 137) and were all up by 17:38:25Z. api-gateway `/health` 200.

**Results**: S1–S13 pass; see `verification-report.md` (BL-017 table) for each scenario's evidence. Summary:
- S2 execution with arguments (metrics origin `ext-fixture`);
- S3 dev MCP `mcp.import` through the ContextResolver URL;
- S4 five server-side rejections;
- S5 anonymous / no-permission / inject, all denied;
- S6 inject denial plus chat;
- S7 `TIMEOUT` in 30 s;
- S8 restart: reconnect, with no spurious events;
- S9 degrade at the third probe failure and recovery on the next probe;
- S10 narrower re-import, removals and `NOT_EXTERNAL`;
- S11 the model called the fixture's `echo`;
- S12 cleanup to baseline;
- S13 unit tests.

**Staging writes in this turn**, all within the plan:
- the redeploy;
- the E2E token's permissions set to `[]` for S5 and restored;
- `docker pause`/`unpause`/`stop`/`start` of the fixture;
- S12 cleanup:
  - product-path removals;
  - the two inactive `ext-fixture*` tombstone records deleted (scoped to kind external, status inactive);
  - the token row deleted;
  - the fixture container removed;
  - the host runner files removed.
- For the token before/after check, a temporary runner (no token) was recreated and removed again.

**Defects found and fixed after `139b4ff6`** (unit tests; not redeployed, as the reply-format and logging fixes don't justify another full restart):
- S3 (BL-012): the dev MCP `mcp.import` stderr logger printed `[object Object]` for the pino-style calls of `ApiGatewayClient`. It now prints JSON.
- S10 (BL-008): the re-import outcome listed a removed tool twice (`removed` and `skipped FILTERED`), so `summary.skipped` was 1 too high. Now one entry per tool; the narrower re-import test asserts it and failed before the fix.

**Note on S4**: the five rejection requests were sent twice. The first run's output was lost because the host-side parse step needed `node`, which the staging host doesn't have. This explains bus counts of 19 requested and 15 failed.

**End state** (REQ-026):
- the rule `mcp-import-request` is kept;
- the worktree overlay `env/staging/tool-orchestrator.yaml` has `ENABLE_EXTERNAL_MCP_IMPORT: true` and `EXTERNAL_MCP_ALLOWED_HOSTS: ""`, and the fixture token is removed;
- the running tool-orchestrator keeps the test allowlist until the next deploy (overlays are resolved at deploy time), and nothing it allows exists any more;
- local token files are deleted.

## REQ-030 – BL-018 closeout and handoff push
**Timestamp**: 2026-12-04T17:54:00Z – 2026-12-04T17:57:04Z
**Context**: LLM progress (closeout after BL-017; AGENTS.md §2.7–2.9.1). PR policy: the human creates the PR (REQ-008).

**Actions**:
- `validate_deliverable.sh` at head `647825a4`: 77 passed, 0 failed, 1 warning (the uncommitted BL-018 start entry).
- `verification-report.md` completed:
  - closeout run;
  - BL-017 table (S1–S13) and the five defects;
  - follow-ups;
  - reconciliation of every backlog item;
  - deviations from the plan.
- `retro.md` (OBS-001..010, PART-001..003, FOLLOW-001..008) and `key-learnings.md` (LEARN-001..008), from the templates.
- **Main checkout overlay** (approved REQ-026): `ENABLE_EXTERNAL_MCP_IMPORT: true` and `EXTERNAL_MCP_ALLOWED_HOSTS: ""` appended to `/…/BitBratPlatform/env/staging/tool-orchestrator.yaml` (git-ignored there). The file is now identical to the worktree overlay; no fixture token; checked that it parses.
- Branch audit against base `48028894`:
  - 99 files, all sprint scope;
  - 18 commits, all `sprint(sprint-72-5vrcoa)`;
  - no secret files;
  - no token values in the added lines.
- `publication.yaml` written with `pushStatus: pending`.
- One handoff push of the feature branch follows this commit. The human creates the PR; the LLM opens none.

**Local cleanup**:
- deleted: the test token files in `/tmp/s72-e2e` (REQ-029);
- removed after the push: the deploy wrappers and logs in `/tmp/s72-e2e`.

**Push** (REQ-030): `git push -u origin feature/sprint-72-5vrcoa-sprint-72-extensibility-extern` succeeded at 2026-12-04T17:57:12Z. The new branch is on origin at `b2187978`, verified with `git ls-remote`. `publication.yaml` records it, and BL-018 is done. This record commit stays local until the completion push. Awaiting the human's completion declaration and PR.

## REQ-031 – Human declares "Sprint complete"
**Timestamp**: 2026-12-05T17:33:00Z
**Human**: "Sprint complete. Please ccomplete the sprint with the MCP tooling, finalize sprint artifacts, then commit and push all changes"

**Interpretation**: completion declaration per AGENTS.md §2.9, `completionMode: normal`. Complete the sprint with the sprint MCP tool, finalize the artifacts (manifest, backlog sprint status, verification report, README, publication record), commit, and push (the completion push, which also carries the handoff record commit `c8f8e257`). Not included: worktree cleanup (after the PR is merged, per §2.9) and deploying the closeout head to staging (human decision; FOLLOW in `retro.md`).

**Actions**:
- `complete-sprint` (sprint MCP, `completionMode: normal`) at 2026-12-05T17:33:26.425Z: validated `verification-report.md`, `retro.md`, `key-learnings.md`; set `sprint-manifest.yaml` to `status: complete`, `completedAt`, `completionMode: normal`.
- The tool also writes the sprint entry to `planning/sprint-index.yaml` in the main checkout's working tree. That checkout already has unrelated uncommitted changes (other sprints' manifests and index entries), so the index change stays there as the tool's state, as in Sprint 71; it is not part of this branch.
- Backlog `sprint.status: complete` (`completion_mode: normal`); verification report (status, BL-018 evidence, reconciliation: 20 done, 1 cancelled), README status and publication record updated; committed and pushed to the sprint branch.
- Completion push: 2026-12-05T17:33:59Z, `b2187978..8656de39`, exit 0; the following records-only commit is pushed as well.

## REQ-032 – Post-completion fix: agent-dev-e2e failure
**Timestamp**: 2026-12-06T00:00:00Z – 2026-12-06T00:12:00Z
**Human**: "We missed a test error, please investigate and remediate" (full `npx jest`: `agent-dev-e2e` › "stops agent-dev context" fails; `docker compose … down`: `service "llm-bot" depends on undefined service "tool-gateway": invalid compose project`).

**Investigation**:
- The generated agent-dev compose gives `llm-bot` a `depends_on: tool-gateway`, but no `tool-gateway` definition is included (tool-gateway is `active: false` since Sprint 66; its compose file is `tool-gateway.compose.yaml.deprecated`).
- Source: `tools/brat/src/context/parse-dependencies.ts` hard-codes "services with the `llm` profile depend on `tool-gateway`" (Sprint 26 code, never updated for the deprecation).
- Pre-existing, not introduced by Sprint 72; but the sprint classified it as environmental (REQ-023, REQ-025, REQ-030) and excluded the suite from `validate_deliverable.sh`. That classification was wrong.

**Fix**:
- `parse-dependencies.ts`: LLM Bits depend on the active tool provider (tool-orchestrator, else tool-gateway only while active); dependencies on inactive or undefined services are dropped.
- `parse-dependencies.test.ts`: three regression tests (tool-orchestrator chosen over inactive tool-gateway; tool-gateway fallback while active; inactive or undefined targets dropped).
- `validate_deliverable.sh`: `agent-dev-e2e` no longer excluded.

**Validation**:
- `agent-dev-e2e` with the old parser: 1 failed (same error); with the fix: 13 passed, 3 skipped; no residue (`git status` clean apart from the change).
- `npm run build` exit 0; eslint clean on the changed files.
- Full `npx jest`: 512 suites passed, 0 failed, 38 skipped; 5681 tests passed.
- `validate_deliverable.sh` (now including `agent-dev-e2e`): 77 passed, 0 failed, 1 warning (the uncommitted fix).

**Records**: verification report correction, retro OBS-011 / FOLLOW-009, key learning LEARN-009, BL-016 history entry. Sprint status stays `complete`; committed and pushed to the sprint branch.
