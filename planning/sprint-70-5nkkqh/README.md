# Sprint 70: Event-Driven Tool Discovery Foundation

**What**: Bits announce `internal.bit.started.v1` / `internal.bit.stopped.v1`. tool-orchestrator discovers tools on start, deprecates them (never deletes) on stop, and reactivates them on restart. The circular self-import is blocked on every path. DocumentStore now supports nested-path queries.
**How**: Feature-flagged (both default off), running alongside `internal.mcp.registration.v1`.
**Status**: Complete (normal), 2026-12-02. All 14 backlog items done; PR human-owned.
**Reference**: [Tool Orchestrator Guide → Tool Discovery & Bit Lifecycle](../../documentation/guides/tool-orchestrator.md#tool-discovery--bit-lifecycle) · [Execution plan](execution-plan.md) · [Backlog](backlog.yaml) · Architecture: `planning/sprint-69-jgzfwu/technical-architecture.md`

## Deliverables

| Backlog | Deliverable | Key files |
|---|---|---|
| BL-012 | Nested-path queries + field validation in PostgresDocumentStore; origin index | `src/common/persistence/postgres-store.ts`, `migrations/033-*.sql` |
| BL-001 | Lifecycle event contract, runtime guard, topic registry, JSON schema | `src/types/events.ts`, `documentation/schemas/bit-lifecycle-event.v1.json` |
| BL-002 | Feature flags (manifest + env-overlay delivery) | `src/common/feature-flags.manifest.json`, `env/local/global.yaml` |
| BL-003 | Bit base class publishes started/stopped (fail-open, bounded) | `src/common/base-server.ts` |
| BL-004 | Circular-import guard (registration path + RegistryWatcher + lifecycle) | `src/apps/tool-orchestrator-service.ts` |
| BL-005 | `bit.started` handling, `bit_registry`, restart detection, reactivation | `modules/lifecycle/bit-lifecycle-coordinator.ts`, `migrations/034-*.sql` |
| BL-006 | `bit.stopped` handling, deprecation, server record inactive, adapter no-op unregister | same + `createToolRegistryAdapter()` |
| BL-007 | Dual-path parity suite; MCP auth reference on `started` | `__tests__/bit-lifecycle-dual-path.test.ts` |

## Feature Flags

| Env var | Manifest key | Default | Where |
|---|---|---|---|
| `ENABLE_BIT_LIFECYCLE_EVENTS` | `bit.lifecycle.events.enabled` | `false` | Bits, via `env/<ctx>/global.yaml` |
| `ENABLE_LIFECYCLE_TOOL_DISCOVERY` | `tool.lifecycle.discovery.enabled` | `false` | tool-orchestrator, via `env/<ctx>/tool-orchestrator.yaml` |

Never list them under `env:` in `architecture.yaml`. Listed keys are required, and services exit when one is missing.

## Deviations From the Sprint 69 Plan (approved or recorded in backlog history)

| Ref | Plan said | Sprint 70 does | Why |
|---|---|---|---|
| D1 | `data.status`, `originServer` | Top-level `status`, `sourceMetadata.mcpServer.name` | Real `ToolRegistryDocument` schema |
| D2 | Bits emit `bit.restarted.v1` | Orchestrator detects restarts via `instanceId` | A new process can't know it restarted |
| D3 | New `discoverAndRegisterTools()` | Reuse service_registry → RegistryWatcher pipeline | One pipeline; natural dedupe |
| D4 | Guard new path only | Guard all paths | Old path self-imports today (367/626 staging tools) |
| D5–D6 | (not covered) | No-op adapter unregister; stale-event guards | Latent TypeError; at-least-once, unordered delivery |
| D7 | In-memory origin filter | DocumentStore nested-path queries + index | REQ-003 |
| BL-002 | Flags in `architecture.yaml` env lists | Env overlays | Listing makes them required (crash risk) |
| BL-007 | (not covered) | `mcpAuth: 'bearer'` on started | Staging Bits require `MCP_AUTH_TOKEN` |
| BL-010 | Agent-dev E2E | Staging E2E | Agent-dev unreliable (REQ-005) |
| BL-010 | `bit deploy <svc> --no-deps` (4 Bits) | `bit deploy --all --loki` | Single-service deploys to remote hosts are broken in brat (REQ-008) |
| BL-003 | (not covered) | `publishLifecycleStarted()` hook + source guard | Staging found api-gateway bypasses `Bit.start()` |
| BL-006 | (not covered) | Per-Bit serialization of started/stopped | Staging found a concurrent started(new)/stopped(old) race |
| BL-013 | (not planned) | Registration subscription acks; `onMessage` ack guard | REQ-009 |
| BL-014 | (not planned) | llm-bot bounds LLM tool names at 128; tool-orchestrator hides disabled and non-lifecycle-deprecated tools from MCP clients; staging self-import rows backed up and deprecated | REQ-010: llm-bot failed every request on staging since 2026-11-30 (pre-Sprint 70) |

## Testing

| Layer | Command / location | Coverage |
|---|---|---|
| Unit + integration | `npx jest` | Full suite; new suites: `nested-path-query`, `bit-lifecycle-events`, `feature-flags-lifecycle`, `base-server-lifecycle-events`, `on-message-ack-guard`, `bit-lifecycle`, `bit-lifecycle-coordinator`, `bit-lifecycle-dual-path`, `mcp-servable-tools`, llm-bot `tools/registry` |
| Real PostgreSQL | Staging, read-only + `BEGIN/ROLLBACK` dry runs | Nested SQL vs hand-written queries, index usage, migrations 033/034 |
| Sprint gate | `planning/sprint-70-5nkkqh/validate_deliverable.sh` | Build, lint, targeted and full tests, contract checks |
| End-to-end | Staging (BL-010), `bit deploy --all --loki --context staging` | Scenarios 1–5 passed plus a mass restart; scenario 6 waived on staging (REQ-007). See [verification-report.md](verification-report.md) §3 |

## Rollback

Set both flags to `false` and redeploy. The registration path is unchanged, and migrations 033/034 are additive (they can stay). Lifecycle-deprecated tools are identifiable by `lifecycle.deprecatedBy = 'bit.stopped'`.

## Follow-ups (Sprint 71+)

- Heartbeat and crash detection (`bit.heartbeat.v1`), and tool lifecycle events (`tool.*.v1`)
- Reactivate on actual re-import rather than on restart, so tools removed in a new Bit version stay deprecated
- Remove the stale `tool-gateway` service_registry record on staging (the 367 self-imported rows were deleted in REQ-011; drop the backup `platform_tool_registry_backup_s70_bl014` once no longer needed)
- Push tool-list changes to connected MCP clients (`tools/list_changed`); then stopped Bits' tools can be hidden too
- Tell the user when llm-bot fails (today egress drops the empty reply: `integration-bit.egress-missing-text`)
- Shrink the LLM tool list (about 280 tools, including every Bit's `bit.*` admin tools)
- Nested-path **merge** semantics for `set(..., merge=true)`
- Fix `tools/brat/src/dev-mcp/agent-dev-e2e.test.ts`, which provisions real contexts into the repo during `npx jest`
- `bid_results` scope filters match nothing (`metadata` is always `{}`)
- brat: single-service `bit deploy <svc>` to remote ssh hosts (temp compose not synced, no `bitbrat-base`, wrong build context)
- Bits do not exit after SIGTERM (`close()` leaves the HTTP server open), so every stop waits 10 s for SIGKILL
- MCP resource discovery errors for scheduler and event-router
