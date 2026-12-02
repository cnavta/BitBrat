# Execution Plan – sprint-70-5nkkqh

**Sprint**: Sprint 70: Event-Driven Tool Discovery Foundation
**Role**: Lead Implementor
**Source documents**: `planning/sprint-69-jgzfwu/technical-architecture.md` (TA), `planning/sprint-69-jgzfwu/implementation-plan.md` (IP, "Sprint 70" section), `planning/sprint-69-jgzfwu/coherence-analysis.md`
**Backlog**: `planning/sprint-70-5nkkqh/backlog.yaml` (BL-001 … BL-012)
**Estimated effort**: 25–40 h (IP estimate 20–35 h, plus ~2 h for the code-reality corrections in §3, plus 3–5 h for DocumentStore nested-path queries, BL-012, added in REQ-003)
**Status**: Approved by human 2026-11-30 (REQ-004), including decisions D1–D8 (D7 revised), the PR policy, and test Bits `utility`, `reflex`, `scheduler`.

---

## 1. Objective

Bits announce their own lifecycle on the message bus (`internal.bit.started.v1`, `internal.bit.stopped.v1`). Tool-orchestrator reacts to those events: it discovers a Bit's tools when the Bit starts and marks them `deprecated` when it stops. Tool-orchestrator never imports its own tools. Feature flags gate the whole feature, so it can roll out gradually alongside the existing `internal.mcp.registration.v1` path without changing that path's behavior.

## 2. Current Code Baseline (verified 2026-11-30)

| Area | Current state | Evidence |
|------|---------------|----------|
| Lifecycle topics and types | None exist. Greenfield. | `src/types/events.ts:346-368` |
| Bit start | Runs startup hooks, listens, then `publishRegistration()` when MCP is enabled | `src/common/base-server.ts:290-305` |
| Bit close | Idempotent. Order: debug-cache → shutdown hooks → unsubscribe → resources (publisher goes last) | `src/common/base-server.ts:311-351` |
| Registration publish | `createMessagePublisher(busPrefix + topic)`, URL = `MCP_EXTERNAL_URL` or `http://<svc>.bitbrat.local:<port>/mcp` | `src/common/base-server.ts:1977-2047` |
| Orchestrator old path | `mcp.registration.v1` → `mcpServerStore.upsert()` → `RegistryWatcher` → `McpClientManager.connectServer()` → `toolRegistryAdapter.registerTool()` | `src/apps/tool-orchestrator-service.ts:428-463, 2686-2741` |
| Circular-import guard | **Missing on the existing path.** Tool-orchestrator publishes its own `mcp.registration.v1` and `handleMcpRegistration` accepts it. | `tool-orchestrator-service.ts:2686` |
| Tool document schema | Top-level `status: 'active' \| 'deprecated' \| 'disabled'`. Origin is stored in `sourceMetadata.mcpServer.name`. There is **no** `data.*` wrapper and **no** `originServer` field. | `modules/types/tool-registry-document.ts` |
| Tool IDs | Platform tools: `mcp:<server>/bit.health` (server-qualified). Domain tools: `mcp:<name>`. | `src/common/mcp/bridge.ts:34` |
| Re-discovery | The adapter only bumps `lastUpdatedAt` on a tool that already exists. It **does not reset `status`**. | `tool-orchestrator-service.ts:220-236` |
| Disconnect | `McpClientManager.disconnectServer()` calls `registry.unregisterTool()`, which the adapter **does not implement**. This is a latent TypeError. | `src/common/mcp/client-manager.ts:347` |
| DocumentStore nested filters | `buildWhereClause`, `orderBy`, and the vector field emit `data->>'<field>'` without splitting dot paths. Nested-field filters (`sourceMetadata.mcpServer.name`) are **not supported**. Field names are interpolated into SQL **without validation**. PostgresDocumentStore is the only real implementation (Firestore is the deprecated raw client and handles dot paths natively). Fixed by BL-012. | `src/common/persistence/postgres-store.ts:174, 201, 456` |
| Latent nested-filter bug | `searchUsers` filters on `profile.username`. On Postgres this compares `data->>'profile.username'`, which is always null, so search by username silently returns nothing. Fixed as a side effect of BL-012. | `src/services/auth/user-repo.ts:353` |
| Tool registry table shape | **Confirmed on staging (REQ-005):** generic `(id text, data jsonb, created_at, updated_at)`, 626 rows. Migration 024's typed-column definition is stale. | staging `\d platform_tool_registry` |
| Self-import corruption (live) | **367 of 626 staging tools (59%) have origin `tool-orchestrator`.** The circular import is active on staging today. Cleanup is out of scope; D4 stops it from growing. | staging read-only query, REQ-005 |
| Table creation | DocumentStore does not create tables. `bit_registry` does not exist on staging, so BL-005 adds migration 034. Migrations are applied manually (`migrations/apply_migration.sh`). | staging `\dt bit_*`; `tools/brat/src/seeding/verify-schema.ts` |
| Feature flags | Manifest-based (`feature-flags.manifest.json`) via `features.enabled(key)`. No lifecycle flags exist yet. | `src/common/feature-flags.ts` |
| Shared env | `defaults.services.env` applies to all services | `architecture.yaml:530-535` |
| Build/tests | `tsc --noEmit` is clean. Orchestrator and `src/common/__tests__` suites: 9/9 pass (28 pass, 2 skipped) | Baseline run REQ-002 |

## 3. Design Decisions Requiring Approval (deviations from TA/IP)

The TA was written against an assumed schema. These decisions adapt it to the real code. **Approving this plan approves D1–D8.**

| ID | Decision | Why | TA/IP reference |
|----|----------|-----|-----------------|
| D1 | Use the **real** `ToolRegistryDocument`: set the top-level `status: 'deprecated'` through `ToolRegistry.updateTool()`. Identify a tool's origin by `sourceMetadata.mcpServer.name`. Do not introduce a `data.*` wrapper and do not migrate the schema. | The TA's `data.status` and `originServer` fields don't exist. Writing them would create orphan fields that nothing reads. | TA §6.1, App. A.1 |
| D2 | Bits publish only `started` and `stopped`. Each process gets a fresh `instanceId` (UUID). **Tool-orchestrator detects a restart** when a `bit_registry` record already exists with a different `instanceId`, and logs `bit_lifecycle.restart_detected`. `BitRestartedEventV1` and `INTERNAL_BIT_RESTARTED_V1` are defined for forward compatibility but **not emitted**. | A container restart is a new process, so a Bit cannot know it "restarted". Only the registry has that history. | IP Task 2 and E2E scenario 2 |
| D3 | `bit.started` discovery **reuses the existing pipeline**. The handler upserts the `McpServerDocument` (`discoverySource: 'internal.bit.started.v1'`), and `RegistryWatcher` → `McpClientManager` performs discovery. There is no direct `connectServer` call and no new `discoverAndRegisterTools()`. | One connection pipeline. Both paths write the same server doc (keyed by Bit name, same URL), so old and new deduplicate naturally (IP risk #1). | TA §6.1 `discoverAndRegisterTools` (doesn't exist) |
| D4 | Apply the circular-import guard to **both** `handleMcpRegistration` (old path) and the lifecycle handlers. | The dual-path phase keeps the old path live, and it self-imports today. Guarding only the new path would leave the Sprint 68 corruption vector open. | IP Task 3 |
| D5 | When `bit.stopped` arrives: mark the Bit's tools `deprecated`, mark `bit_registry.status = 'stopped'`, and set the `McpServerDocument` status to `inactive` so the watcher disconnects and reconnect attempts stop. Add a no-op `unregisterTool`/`unregisterResource` to the orchestrator adapter so persisted tools are kept and not deleted. | Tools must stay in the registry (TA §2.3 #2). It also fixes the latent TypeError. | TA §6.1 `handleBitStopped` |
| D6 | Ignore stale `stopped` events. If `event.instanceId` ≠ the `instanceId` in `bit_registry`, log `bit_lifecycle.stale_stop_ignored` and do nothing. | Delivery is at-least-once and unordered. During a rolling restart the old instance's `stopped` can arrive after the new instance's `started`, which would wrongly deprecate live tools. | Not covered in TA (gap) |
| D7 | *(Revised in REQ-003)* **Add nested-path query support to DocumentStore** (BL-012). Dotted fields like `a.b.c` compile to `data #>> '{a,b,c}'` / `data #> '{a,b,c}'`. Single-segment fields produce byte-identical SQL to today. Every segment is validated against `^[A-Za-z0-9_]+$`. Select tools by origin with `store.query(..., { field: 'sourceMetadata.mcpServer.name', operator: '==' })`, backed by an expression index migration. No new top-level `originServer` field. | Server-side filtering is ready for Sprint 71 heartbeat queries. It also fixes the `searchUsers` bug and closes the unvalidated-field SQL interpolation. Costs 3–5 h. | TA App. A.4 |
| D8 | Publish lifecycle events with the same mechanism as `publishRegistration` (`createMessagePublisher` + `busPrefix`). Factor the MCP URL into a shared helper so `mcpEndpoint` is byte-identical to the registration `url`. | Reuses a proven path. If the URLs matched only approximately, the two paths would keep overwriting each other's server doc. | TA §4.1 uses `getResource('publisher')` |

**Event schema additions** (additive to TA §3.2): `instanceId: string` and `correlationId: string` (`bit-<name>-<instanceId>-<eventType>`), for idempotency and log correlation per CLAUDE.md.

## 4. Scope

### In scope
- Topic constants and TypeScript interfaces for Bit lifecycle events (`started`, `stopped`, `restarted` type-only, `heartbeat` type-only)
- Topic declarations in `architecture.yaml`, plus entries in `documentation/reference/topic-catalog.md`
- Feature-flag manifest entries and env plumbing: `bit.lifecycle.events.enabled` (`ENABLE_BIT_LIFECYCLE_EVENTS`) and `tool.lifecycle.discovery.enabled` (`ENABLE_LIFECYCLE_TOOL_DISCOVERY`). Both default to `false`.
- `Bit` base class: flag-gated, fail-open publishing of `started` (after listen and after registration) and `stopped` (first step of `close()`, before the publisher shuts down)
- Tool-orchestrator: `bit_registry` collection, `handleBitStarted`, `handleBitStopped`, restart detection, stale-stop guard, reactivation of deprecated tools on restart
- Circular-import guard on both registration paths
- DocumentStore nested-path queries: `PostgresDocumentStore` filters, `orderBy`, and vector field; field-segment validation; JSDoc on `QueryFilter.field`; expression index migration for `sourceMetadata.mcpServer.name`
- Backward compatibility: with both flags off, the old path behaves unchanged
- Unit tests, an agent-dev E2E validation run, guide documentation, and sprint closeout artifacts

### Out of scope (later sprints, per IP)
- Heartbeat timer, heartbeat handler, stale-tool detection (Sprint 71). TA §4.1 places `startHeartbeat()` in `start()`; this sprint omits it.
- `tool.registered/updated/deprecated/removed.v1` publishing and `ToolEventPublisher` (Sprint 71)
- Status enforcement during tool execution, and tool metrics (Sprint 71)
- Nested-path **merge** semantics for `set(..., merge=true)`. It stays a shallow top-level `||` merge; Sprint 70 only updates the top-level `status`.
- Nested paths in the Firestore driver (deprecated; the native client already supports dot paths)
- External MCP import (Sprint 72)
- `DEPRECATE_MCP_REGISTRATION_V1` flag and removal of the old path (Phase 3, after Sprint 72)
- Repairing the existing data corruption from Sprint 68

## 5. Deliverables → Backlog Map

| # | Deliverable | Files | Backlog |
|---|-------------|-------|---------|
| 1 | Lifecycle topic constants and interfaces | `src/types/events.ts` | BL-001 |
| 2 | Topic registry and catalog | `architecture.yaml` (`topics:`), `documentation/reference/topic-catalog.md` | BL-001 |
| 3 | Feature flags and env plumbing | `src/common/feature-flags.manifest.json`, `architecture.yaml` (`defaults.services.env`, `tool-orchestrator.env`) | BL-002 |
| 4 | Bit lifecycle publishing and tests | `src/common/base-server.ts`, `src/common/__tests__/base-server-lifecycle-events.test.ts` | BL-003 |
| 5 | Circular-import guard (both paths) and tests | `src/apps/tool-orchestrator-service.ts`, `src/apps/tool-orchestrator-service/__tests__/bit-lifecycle.test.ts` | BL-004 |
| 5a | DocumentStore nested-path queries, tests, and index migration | `src/common/persistence/postgres-store.ts`, `src/common/persistence/interfaces.ts`, `src/common/persistence/__tests__/nested-path-query.test.ts`, `migrations/033-*.sql` | BL-012 |
| 6 | `bit.started` handler, `bit_registry`, restart detection, reactivation | `tool-orchestrator-service.ts`, optionally `modules/lifecycle/bit-registry.ts`, tests | BL-005 |
| 7 | `bit.stopped` handler, deprecation, stale-stop guard, adapter no-op unregister | `tool-orchestrator-service.ts`, tests | BL-006 |
| 8 | Dual-path parity and backward-compatibility tests | `__tests__/bit-lifecycle-dual-path.test.ts` | BL-007 |
| 9 | Documentation | `documentation/guides/tool-orchestrator.md` (lifecycle section, flags, rollback), `planning/sprint-70-5nkkqh/README.md` | BL-008 |
| 10 | Validation script | `planning/sprint-70-5nkkqh/validate_deliverable.sh` | BL-009 |
| 11 | Agent-dev E2E validation evidence | `planning/sprint-70-5nkkqh/verification-report.md` | BL-010 |
| 12 | Closeout | `verification-report.md`, `retro.md`, `key-learnings.md`, `publication.yaml`, manifest | BL-011 |

## 6. Execution Order

WIP limit 1. Items run in backlog order, and dependencies are enforced.

```
BL-012 DocumentStore nested paths (no deps) ───────────────────────┐
BL-001 schemas ─┬─> BL-003 Bit publishing ───────────────┐          │
BL-002 flags  ──┘                                         │          │
BL-001 ──> BL-004 circular guard ─> BL-005 started ─> BL-006 stopped ─> BL-007 parity
                                                                          │
                                        BL-008 docs <──────────────────────┤
                                        BL-009 validate script <───────────┘
                                                 │
                                        BL-010 agent-dev E2E ─> BL-011 closeout
```

**Working order**: BL-012 → BL-001 → BL-002 → BL-003 → BL-004 → BL-005 → BL-006 → BL-007 → BL-008 → BL-009 → BL-010 → BL-011. BL-012 was appended to the end of the backlog (AGENTS.md §2.4.1). It runs first because it has no dependencies, BL-005/BL-006 depend on it, and it touches shared persistence, so any regression should surface before the lifecycle work stacks on top of it.

Planned commit points (one coherent commit per item, per AGENTS.md §2.5.1): BL-012 → BL-001+BL-002 → BL-003 → BL-004 → BL-005 → BL-006 → BL-007 → BL-008+BL-009 → BL-010 evidence → BL-011.

## 7. Acceptance Criteria (sprint level)

1. With `ENABLE_BIT_LIFECYCLE_EVENTS=true`, every MCP-enabled Bit publishes exactly one `internal.bit.started.v1` after it starts listening. On graceful shutdown (SIGTERM/SIGINT/`close()`) it publishes one `internal.bit.stopped.v1`, before resources are torn down.
2. Publishing failures never block startup or shutdown. They are logged at `warn` as `bit_lifecycle.event_publish_failed`.
3. With `ENABLE_LIFECYCLE_TOOL_DISCOVERY=true`, a `bit.started` event from a Bit results in its tools in `platform_tool_registry` with `status: 'active'` and a `bit_registry/<bitName>` document with `status: 'active'`.
4. A `bit.stopped` event from the current instance sets every tool whose `sourceMetadata.mcpServer.name` equals that Bit to `status: 'deprecated'`. **No tools are deleted.** `bit_registry` becomes `stopped`.
5. When a Bit restarts, tool-orchestrator logs `restart_detected` and its previously deprecated tools return to `active`.
6. A stale `stopped` event (mismatched `instanceId`) is ignored. Tools remain `active`.
7. Tool-orchestrator never imports its own tools on either path. After a tool-orchestrator restart, the registry contains no `mcp:tool-orchestrator/*` tools.
8. With both flags `false`, existing tests pass unchanged and the registration path behaves as before. The one intended change is the D4 self-guard.
9. With both flags `true`, the old and new paths produce the same tool set for each Bit (100% parity) with no duplicates.
10. `IDocumentStore.query()` supports dotted nested paths for every operator and for `orderBy` on PostgreSQL. Single-segment queries emit byte-identical SQL to the baseline. Invalid field segments are rejected before any SQL runs. `searchUsers({ username })` returns matching users on PostgreSQL.
11. `npm run build`, `npm run lint` (changed files), and `npm test` pass. The agent-dev E2E scenarios in §8 pass, and evidence is recorded.

## 8. Testing and Validation Strategy

**Unit (Jest; persistence mocked, per CLAUDE.md)**
- `nested-path-query.test.ts` (mocked `pg`, asserting the generated SQL and params): nested path for all 11 operators, `orderBy`, and the vector field; snapshot of single-segment SQL matching the baseline for every operator; rejection of `a;b`, `a'b`, `a..b`, empty segments; `user-repo` `searchUsers` username filter compiles to a nested path. Existing `postgres-store.test.ts` and `array-operators.test.ts` pass unchanged.
- `base-server-lifecycle-events.test.ts`: flag off → nothing published; flag on → `started` published once with the correct payload (bitName, instanceId, mcpEndpoint == registration URL, capability counts); `close()` publishes `stopped` once (idempotent) before shutdown hooks run; a publisher that throws does not break `start()`/`close()`; Bits without MCP publish `started` with no `mcpEndpoint`.
- `bit-lifecycle.test.ts` (orchestrator, mocked `IDocumentStore`, `mcpServerStore`, `ToolRegistry`): self-skip on both paths; `started` upserts `bit_registry` and the server doc; restart detection; reactivation of deprecated tools; `stopped` deprecates only tools from the matching origin; stale-stop guard; `mcpExposure: 'none'` is skipped; flag off means no subscriptions.
- `bit-lifecycle-dual-path.test.ts`: the registration event and the started event for the same Bit produce one server doc with an identical URL, and the tool count matches.

**Regression**: full `npm test`, `npm run build`, `npm run lint`.

**Staging E2E (BL-010)**: *(REQ-005: agent-dev environments are unreliable, so validation uses the `staging` context.)* Before deploying, the deploy plan is confirmed with the human, because staging is shared. Steps: apply migrations 033/034, then deploy the sprint branch with `bit deploy --context staging` and both flags on. Test Bits are `utility`, `reflex`, `scheduler`. Stop Bits with `docker -H <staging> stop` (SIGTERM). Verify with `fleet_logs --context staging`, read-only `psql` against `bitbrat-staging-postgres-1` (`platform_tool_registry`, `bit_registry`, `mcp_server_registrations`), and NATS subject observation via `nats-box`.

| # | Scenario | Pass condition |
|---|----------|----------------|
| 1 | Fresh deploy: tool-orchestrator first, then 3 Bits | 3× `started_received`; all 3 Bits' tools are `active`; 3 `bit_registry` docs |
| 2 | Restart one Bit | `restart_detected` logged; tools return to `active`; no duplicate tool IDs |
| 3 | Stop one Bit | Its tools are `deprecated` and still present; other Bits are unaffected |
| 4 | Circular import | Restart tool-orchestrator → `skipping_self` logged; the count of tool-orchestrator-origin rows does not grow (baseline 367) and no `lastUpdatedAt` is bumped |
| 5 | Dual-path parity | Per-Bit tool count via old path equals new path; 0 duplicate canonical names introduced |
| 6 | Flags off | Redeploy with flags off → no lifecycle events on the bus; registration path still works |

## 9. Deployment Approach

- No production deployment this sprint. Validation runs in the **staging** context (REQ-005) via `bit deploy --context staging`, which is driven by `architecture.yaml`. Migrations 033 (index) and 034 (`bit_registry`) are applied to staging during BL-010, after the human confirms the deploy plan.
- Flags default to `false` in the manifest and in `architecture.yaml`, so merging is behavior-neutral apart from D4. The rollout itself (IP "Rollout Strategy" Phase 1, staging canary) is a human decision after merge.
- **Rollback**: set both env flags to `false` and redeploy the affected services. No schema migration exists to undo. The `bit_registry` docs are inert when the flag is off.

## 10. Completion Handoff and PR Policy

- Push behavior: AGENTS.md default. No intermediate pushes; push the branch once when the work is complete, validated, and verified (§2.8).
- PR desired: yes (REQ-004)
- PR owner and timing: **human** creates the PR against `main` after the LLM pushes the completed, verified branch at handoff (REQ-004). The LLM does not open a PR.

## 11. Release Decision

- Release guidance defined: no. Merging to `main` with a version bump triggers the automated release workflow. A version bump (`npm run release -- minor`) is **not** done unless the human directs it.
- Policy reference: CLAUDE.md "Version Management / Automated Releases"

## 12. Dependencies

| Dependency | Needed by | Status |
|------------|-----------|--------|
| Sprint 69 architecture and plan | All | Available |
| Staging environment (`staging.bitbrat.lan`, remote Docker over SSH) | BL-010 | Reachable; read-only access verified (REQ-005) |
| Human confirmation of the staging deploy plan | BL-010 | Requested when BL-010 starts |
| Human approval of D1–D8 | BL-001+ | Approved (REQ-004) |

## 13. Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| Rolling-restart event reordering deprecates live tools | High | D6 instanceId guard plus unit test and E2E scenario 2 |
| Domain tool IDs (`mcp:<name>`) can collide across Bits, so first-registrant owns `sourceMetadata` | Medium | Existing behavior, not made worse. Deprecation only touches tools whose recorded origin matches. Documented as a Sprint 71 follow-up. |
| Old and new paths flap the server doc | Medium | D3 + D8: one doc key and a byte-identical URL; parity test (BL-007) |
| `stopped` published after the bus connection closes | Medium | Publish as the first step of `close()`, before shutdown hooks and resources (unit-tested ordering) |
| Nested-path change regresses one of ~20 repositories on the shared store | High | Single-segment SQL must be byte-identical (snapshot-tested per operator); BL-012 runs and is committed first; full `npm test` before moving on; real-Postgres check in agent-dev |
| A stored document uses a literal dotted key, which would now be interpreted as a path | Low | No such keys found in the code survey (REQ-003). Documented in the `QueryFilter.field` JSDoc. |
| Live `platform_tool_registry` shape differs from what the index migration expects | Medium | BL-012 confirms the live schema in agent-dev before writing migration 033; `CREATE INDEX IF NOT EXISTS` |
| Staging is shared; a deploy affects others | Medium | Flags default off; deploy plan confirmed before BL-010; rollback = flags off + redeploy previous images; migrations are additive and idempotent |
| Agent-dev unavailable (REQ-005) | Resolved | Validation moved to staging |

## 14. Definition of Done

AGENTS.md §3 Project-Wide DoD, with no overrides. Additionally: every backlog item is `done` with evidence (or deferred/cancelled with human direction), `validate_deliverable.sh` passes, the agent-dev E2E evidence is recorded in `verification-report.md`, and the branch is pushed per §10.

## 15. Amendment A1: Ack internal.mcp.registration.v1 (REQ-009, BL-013)

- **Scope change**: adds one small deliverable; the sprint goal is unchanged. Not substantial under Rule S4, so no approval pause; the human asked for the fix directly.
- **Why**: staging E2E showed the Sprint 65 registration subscription never acks. `Bit.onMessage` defaults to `ack: 'explicit'` and the NATS driver auto-acks only in `'auto'` mode, so JetStream redelivers every registration after `NATS_ACK_WAIT_SECONDS` (60). The in-process dedupe drops the redelivery (22 `message_consumer.dedupe.drop` on staging) until an orchestrator restart inside the window re-stores it, causing an extra write and reconnect.
- **Change**: tool-orchestrator's subscription is extracted to `subscribeMcpRegistration()` with `ack: 'explicit'` and `ctx.ack()` in `finally` (fail-open, same as the lifecycle handlers and context-pack). The same minimal fix applies to tool-gateway (inactive). A source guard requires every `onMessage` handler in `src/apps` and `src/common` to ack or use `ack: 'auto'`.
- **Verification**: unit tests (ack on stored, unchanged, self, invalid, store failure, thrown); the guard fails before the fix and passes after; staging check that no registration dedupe drops occur and no re-store happens after an orchestrator restart.

## 16. Amendment A2: Restore llm-bot replies on staging (REQ-010, BL-014)

- **Scope change**: one small deliverable plus an approved staging data cleanup; the sprint goal is unchanged. The human approved the fix and the cleanup (REQ-010), and chose the cleanup variant explicitly after the serve-all-statuses finding.
- **Why**: llm-bot has failed every request on staging since 2026-11-30 03:17Z (before any Sprint 70 deploy). OpenAI rejects the whole request: `Invalid 'tools[n].name': string too long` (max 128). tool-orchestrator caps exposed names at 128 (Sprint 68), then `McpBridge` adds `mcp:` and llm-bot's `ToolRegistry` sanitizes it to `mcp_`, so names of 125-128 characters become 129-132. All 9 over-length names came from the 367 self-import rows (stacked namespaces). Separately, tool-orchestrator served every registry row regardless of `status`, so deprecating rows (Sprint 70 stop handling, or a cleanup) never removed them from clients.
- **Change**:
  1. llm-bot `ToolRegistry.getToolName` bounds names at 128: longer names are cut and suffixed with 8 hex characters of sha256(tool id). The same function serves `getTools()` and `getToolBySanitizedName`, so names stay consistent.
  2. tool-orchestrator `servableTools()`, applied in `getMcpServer()` (SSE) and every branch of `getMcpServerForNamespaces()`, hides `disabled` tools and non-lifecycle deprecations. The first version (`a6046333`) served `active` only; staging deploy 5 showed llm-bot connecting mid-deploy with 74 of 278 tools, because other Bits' tools were lifecycle-deprecated at that moment and llm-bot lists tools only on connect. `47c411ca` keeps serving `deprecatedBy = bit.stopped` tools. The cache, `tool.list`, compositions and execution are unchanged.
  3. Staging data: the 367 rows with `sourceMetadata.mcpServer.name = tool-orchestrator` are copied to `platform_tool_registry_backup_s70_bl014`, then set `deprecated` with `lifecycle.deprecatedBy = cleanup.self-import` in one transaction that aborts unless exactly 367 rows are backed up and updated. The marker differs from `bit.stopped`, so lifecycle reactivation never restores them.
- **Verification**: unit tests that fail on the pre-fix code for both changes; staging redeploy (`--all --loki`); llm-bot's tool list has no name over 128 and no self-import tools; a live chat message gets a reply; the self-import rows stay deprecated.
- **Rollback**: revert the two commits; restore rows with `UPDATE platform_tool_registry r SET data = b.data, updated_at = b.updated_at FROM platform_tool_registry_backup_s70_bl014 b WHERE r.id = b.id`.
