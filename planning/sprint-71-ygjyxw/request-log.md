# Request Log – sprint-71-ygjyxw

## Request 1
**Timestamp**: 2026-12-02T16:29:26.435Z
**Prompt**: Start sprint
**Interpretation**: User initiated sprint via MCP start-sprint tool (unified worktree model)

**Details**:
- Title: Sprint 71: Tool Lifecycle Reliability - Heartbeat & Graceful Degradation
- Goal: Make the event-driven tool lifecycle (Sprint 70 foundation) resilient to failures: Bits publish periodic bit.heartbeat.v1 events, tool-orchestrator detects stale tools and marks them degraded, tool execution enforces status checks (active/degraded/deprecated/inactive/removed) with graceful errors, tool lifecycle events (tool.registered/updated/deprecated/removed.v1) are published for every state transition, and tool execution metrics (success/failure, latency, error categories, current and historic error rates) are tracked for future LLM-driven tool selection. All behavior feature-flagged and validated end-to-end.
- Owner: christophernavta

**Actions**:
- Created git worktree: .worktrees/sprint-71-ygjyxw/
- Created feature branch: feature/sprint-71-ygjyxw-sprint-71-tool-lifecycle-relia
- Created planning directory in worktree: .worktrees/sprint-71-ygjyxw/planning/sprint-71-ygjyxw/
- Created sprint-manifest.yaml in worktree

**Artifacts** (all in worktree, on feature branch):
- .worktrees/sprint-71-ygjyxw/planning/sprint-71-ygjyxw/sprint-manifest.yaml
- .worktrees/sprint-71-ygjyxw/planning/sprint-71-ygjyxw/request-log.md

**Note**: This sprint uses the unified worktree model where ALL sprint work (code + planning artifacts)
happens in the worktree. After PR merge, planning artifacts will be in main repo at planning/sprint-71-ygjyxw/

**Traceability note (added in REQ-002)**: the human's wording was "We are starting a new sprint." with the Lead Implementor role assigned. It was treated as the explicit "Start sprint" instruction (Rule S1). Preconditions checked before start: `check-sprint-status` reported no active sprint, and all main-checkout manifests were `complete`. Local `main` is stale (`543ade43`); the sprint branches from `origin/main` = HEAD `53b1966d` (Release 0.52.0), which includes Sprint 70. Worktree verified: `pwd` = `.worktrees/sprint-71-ygjyxw`, branch `feature/sprint-71-ygjyxw-sprint-71-tool-lifecycle-relia`, status clean except the new planning directory.

---

## REQ-002 – Planning: Sprint Execution Plan and prioritized backlog
**Timestamp**: 2026-12-02T16:41:00Z
**Human intent**: As Lead Implementor, read `planning/sprint-69-jgzfwu/implementation-plan.md` and `technical-architecture.md`. Then produce a Sprint Execution Plan and a trackable, prioritized YAML backlog that breaks Sprint 71 into achievable, verifiable tasks.

**LLM interpretation**: Sprint 71 is the IP's "Reliability - Heartbeat & Graceful Degradation" phase (IP Tasks 1–11), built on Sprint 70's shipped code rather than on the TA's assumed schema. This is the planning phase only; no implementation before approval (AGENTS.md §2.4).

**Inputs read**:
- IP: overview, the Sprint 71 section, rollout, testing, monitoring, success metrics
- TA: §1–3, §4.2, §5, §6.1 heartbeat handler, §6.2, §8–10, App. A–B
- Sprint 70: README, verification report, retro follow-ups, key learnings
- Templates: `documentation/reference/execution-plan-template.md`. `documentation/reference/backlog-template.md` **does not exist**, so the backlog follows the AGENTS.md §2.3.1 schema and the Sprint 70 backlog format.

**Code survey** (read-only; delegated survey plus spot checks of `tool-registry-document.ts:9`, `tool-gateway.ts:192-336, 770-830, 1211-1293`):
- The heartbeat type and constant are reserved but not emitted or registered.
- `ToolStatus` has no `degraded`.
- `ToolGateway.execute` has no status check and uses a 5-minute tool cache.
- No `internal.tool.*` events and no execution-metrics persistence exist.
- DocumentStore supports nested-path `<`/`>=` on ISO timestamps and batch delete, but has no aggregate API, and a new collection needs a migration (latest is 034).

**Baseline** (worktree, after `npm ci`):
- `npx tsc --noEmit` is clean.
- Targeted suites (tool-orchestrator, base-server lifecycle, ack guard, lifecycle types, persistence): 29 passed, 3 skipped; 414 tests passed, 30 skipped, 0 failed.
- `npm ci` warned that npm's install-scripts policy skipped the `protobufjs` postinstall. Tests are unaffected; noted for validation.

**Conflicts in the source documents**, resolved in the plan:
- Deprecated execution: TA §8.1 executes with a warning, IP Task 6 rejects. Resolved by D6.
- Heartbeat-timeout event: TA §5.1 says `tool.deprecated.v1`, IP Task 9 says `tool.updated.v1`. Resolved by D7.
- Per-tool `lastSeenAt` writes on every heartbeat (TA §6.1). Replaced by D2.

**Outputs**:
- `planning/sprint-71-ygjyxw/execution-plan.md`: objective, code baseline, decisions D1–D10, scope, deliverables map, order, acceptance, testing and staging scenarios, deployment, PR policy, dependencies, risks, DoD
- `planning/sprint-71-ygjyxw/backlog.yaml`: BL-001…BL-017, all `todo` / `approval: pending`. P0 ×12, P1 ×3, P2 ×2. Estimate 40–65 h, of which the P2 items are 3–5 h.

**Decisions requested from the human**:
1. Approve the plan and D1–D10.
2. Confirm the PR policy (proposed: same as Sprint 70; human creates the PR after the push).
3. Include or defer the P2 items BL-012 (`tool.metrics` tool) and BL-013 (heartbeat self-healing).
4. Confirm that staging (not agent-dev) is the E2E target, with the deploy plan confirmed again before BL-016.

**State changes**: none to code. Manifest stays `planning`. No commits yet; the planning artifacts will be committed after approval as the first sprint commit.

---

## REQ-003 – Plan approved; implementation begins
**Timestamp**: 2026-12-02T16:54:00Z
**Human intent**: "Sprint 71 planning approved, please begin implementation, being sure to keep the backlog up to date as statuses change."

**LLM interpretation**: The approval covers the REQ-002 plan as written. The four open decisions are resolved as follows:
1. D1–D10 are approved.
2. PR policy is approved as proposed: the human creates the PR against `main` after the LLM pushes the verified branch.
3. P2 items BL-012 (`tool.metrics`) and BL-013 (heartbeat self-healing) stay in scope. The approved plan lists them in scope, and the human did not defer them.
4. Staging is the E2E target. The staging deploy plan (migration 035, flags, `bit deploy --all`) is still confirmed with the human before any staging write in BL-016, as the plan states.

The human explicitly asked for backlog updates on every status change. The LLM updates `backlog.yaml` at each transition (start, block, done) per AGENTS.md §2.3.1, not only at closeout.

**Actions**:
- Manifest `planning` → `in-progress` via MCP `update-sprint-status` (manifest and sprint index updated atomically).
- `backlog.yaml`: all 17 items set to `approval: approved` with a REQ-003 history entry; `sprint.status: in-progress`.
- `execution-plan.md`: status line, §10 PR policy and §12 dependency row updated to "approved (REQ-003)".
- **Traceability correction**: REQ-002 artifacts carried the timestamp `2026-12-02T17:30:00Z`, which is later than the actual write time (files saved at 16:41Z; this turn is 16:54Z). All REQ-002 timestamps in `backlog.yaml` and this log were corrected to `2026-12-02T16:41:00Z` so item history stays in chronological order. No content was changed.
- Backlog transitions are made with a local helper script (outside the repo, not a deliverable) that edits the file in place without reformatting and validates the YAML after each edit: allowed status values, and a `blocked_reason` for blocked items.

**Next**: commit the planning artifacts as the first sprint commit, then start BL-001 (staging read-only baseline).

---

## REQ-004 – BL-001 staging read-only baseline
**Timestamp**: 2026-12-02T16:55:13Z – 2026-12-02T16:56:42Z
**Context**: First approved backlog item (REQ-003). No staging writes. psql ran with `PGOPTIONS='-c default_transaction_read_only=on'` (verified `default_transaction_read_only = on`). NATS and Loki were read-only too: `stream info`/`stream subjects` and `query_range`.

**Staging baseline (2026-12-02 ~16:56Z)**:
| Check | Result |
|-------|--------|
| Containers | 26 running, up about 20 h (the Sprint 70 deploy 6 at 2026-12-01T20:43Z). `context-pack` reports **unhealthy**: pre-existing, not caused by Sprint 71 |
| `platform_tool_registry` | 259 rows, all `active`. 0 with origin `tool-orchestrator`, so the self-import baseline is zero. 0 rows mention `degraded`. Newest `importedAt` is `2026-12-01T20:43:05.674Z` |
| Origins | 18 Bits (11–25 tools each), `Tavily Web Search` (2 external MCP tools, no Bit), and 1 composition (`grockle`, no `mcpServer`). Neither non-Bit origin has a `bit_registry` doc, so heartbeat degradation can't touch them |
| `bit_registry` | 18 docs, all `active`, all with `instanceId`. `lastEventAt` 2026-12-01T20:42:57Z–20:43:10Z, `restartCount` 5–8. No heartbeat fields (expected). tool-orchestrator has no doc (self-guard) |
| Migration 035 tables | `tool_execution_metrics` and `tool_metrics_aggregates` don't exist (expected) |
| JetStream `BITBRAT` | subjects `staging.>`; `retention: limits` with **`max_age 0`, `max_bytes -1`, `max_msgs -1`, so retention is unbounded**; file storage, `discard old`. State: 140,271 msgs / 187.4 MB since 2026-11-25T20:17Z (about 20k msgs/day), 30 subjects. `staging.internal.bit.started.v1` 138 msgs, `stopped.v1` 118 |
| Last successful llm-bot run | `llm_bot.processed` `status: OK` at **2026-12-02T02:08:00Z** (dev-MCP chat). Earlier: 2026-12-01T21:07:44Z (Twitch) |
| llm-bot served tools | `mcp.client_manager.list_tools.completed` `toolCount: 288` from tool-orchestrator at 2026-12-01T20:43:07Z (connect-time list). Note: this log is emitted at `level: error` although it reports success. Pre-existing log-level misclassification, out of scope |

**Heartbeat retention impact (risk §13)**: the stream retains every `staging.>` subject without limit. About 19 heartbeat-capable Bits at the default 30 s interval add about 2,280 msgs/h, **about 55k msgs/day (2.7× today's total rate)**. At an estimated 0.5–0.7 KB per heartbeat that is about 27–38 MB/day, about 1 GB/month. The plan calls for raising this with the human before BL-016. It doesn't block implementation, because heartbeat code only runs on staging after the BL-016 deploy. Options for the human (decision needed before BL-016):
- (a) accept as is;
- (b) set a stream `max_age` (infra change, outside Sprint 71 scope unless amended);
- (c) use a longer `BIT_HEARTBEAT_INTERVAL_MS` on staging (e.g. 60 s, which halves the volume; the timeout scales as `max(90 s, 3×interval)`).

**Worktree overlay**: copied the main checkout's `env/staging/` into the worktree (`cp -Rp`; `diff -rq` reports them identical). It contains `ENABLE_BIT_LIFECYCLE_EVENTS: true` (`global.yaml`) and `ENABLE_LIFECYCLE_TOOL_DISCOVERY: true` (`tool-orchestrator.yaml`). `git status` doesn't list it: it is excluded by `.git/info/exclude` (`/env/staging/`). `.secure.staging` was already present in the worktree.

**Backlog**: BL-001 `todo → in-progress → done`.

---

## REQ-005 – BL-002 event contracts and BL-003 flags/config
**Timestamp**: 2026-12-02T16:56:52Z – 2026-12-02T17:03:04Z
**Context**: Continuing approved scope (REQ-003). These are the first two code items. They are committed together, as planned in execution plan §6.

**BL-002 (contracts)**:
- `src/types/events.ts` additions:
  - additive `heartbeatIntervalMs` on the lifecycle base type (required on `BitHeartbeatEventV1`)
  - `isBitHeartbeatEventV1`, a strict guard: positive interval, and `metadata.uptime/health/toolCount`
  - the four `INTERNAL_TOOL_*_V1` constants and `TOOL_LIFECYCLE_TOPICS`
  - the `ToolLifecycleEventV1` base plus four subtypes (adds `eventId`, `correlationId`, `origin`, `trigger`), and `isToolLifecycleEventV1`
- Schemas: new `documentation/schemas/tool-lifecycle-event.v1.json`, which uses per-type `if/then` required fields. `bit-lifecycle-event.v1.json` now covers heartbeat (conditional required fields), and its "Sprint 70 emits only started/stopped" text was removed. The edits are minimal text changes, because re-serializing reformatted the whole file (that attempt was reverted).
- `architecture.yaml`: five topics. `brat config validate`: valid. `topic-catalog.md`: heartbeat entry, a new "Tool Lifecycle Topics" section with the emission map, and quick-reference rows.
- **Deviation from TA §3.3, within D7**: `registered.source.type` carries the registry `ToolSource` (`mcp|internal|composition`) instead of the TA's `bit|external-mcp`. The orchestrator can't reliably tell a Bit from an external MCP server when it creates a row. `updated` gains an optional `reason`. `ToolLifecycleStatus` is `active|degraded|deprecated|disabled` (D1: no `inactive`/`removed`).
- **Finding (affects BL-005)**: every heartbeat needs a unique `correlationId`. Redis idempotency is on in staging and local (`REDIS_IDEMPOTENCY_ENABLED: true`, TTL 300 s), and its key is `bitbrat:idempotency:{topic}:{correlationId}:{source}` (`src/common/idempotency-middleware.ts`). With the Sprint 70 convention `bit-<bit>-<instance>-<eventType>`, which is stable per process, tool-orchestrator would skip every heartbeat after the first for 300 s. `lastHeartbeatAt` would then move only about every 5 minutes, and a 90 s monitor would degrade every live Bit. Resolution: heartbeats use `bit-<bit>-<instance>-heartbeat-<seq>`. This is documented in the type, the schema and the catalog, and BL-005 will cover it with a unit test.

**BL-003 (flags/config)**:
- The manifest adds `tool.heartbeat.monitor.enabled`, `tool.status.enforcement.enabled`, `tool.lifecycle.events.enabled` and `tool.execution.metrics.enabled` (env `ENABLE_TOOL_*`), all default `false`, with `FF_*` constants.
- New `src/common/tool-lifecycle-config.ts`:
  - `readNumericSetting` reads the five optional settings with code defaults 30000/90000/60000/60000/30.
  - Non-integer, negative or below-minimum values fall back to the default and log `config.numeric_setting.invalid` at warn.
  - Minimums are 1000 ms, and 1 day for retention. A heartbeat interval of `0` is valid and means disabled.
  - `effectiveHeartbeatTimeoutMs = max(base, 3×interval)`.
- `env/local/global.yaml` sets the four flags `false` with comments. `architecture.yaml` gets only a comment in the tool-orchestrator block; no `env:` entries.
- Source guard test: it walks every `env:` list in `architecture.yaml` and calls `Bit.computeRequiredKeysFromArchitecture` for every service. Neither may contain the four flags or the five numeric settings.

**Validation**: `npx tsc --noEmit` clean; `npm run build` OK; ESLint on the 5 changed TS files clean; `brat config validate` valid. Jest: `src/types`, the feature-flags suites and `tools/brat/src/cli/setup.test.ts` pass, 6 suites and 87 tests.

**Backlog**: BL-002 `todo → in-progress → done`; BL-003 `todo → in-progress → done`.

**Commit**: `sprint(sprint-71-ygjyxw): add heartbeat/tool lifecycle contracts and Sprint 71 flags` (stages only the files listed in `git status`: the contracts, schemas, catalog, architecture.yaml, flags, config module, tests and planning artifacts).

---

## REQ-006 – BL-004 tool status model
**Timestamp**: 2026-12-02T17:03:28Z – 2026-12-02T17:07:26Z
**Context**: Approved scope (REQ-003), D1 and D6.

**Changes**:
- `ToolStatus` adds `degraded`. `ToolLifecycleInfo` adds `degradedBy: 'heartbeat.timeout'`, `degradedAt`, `degradedReason` and `recoveredAt`. The doc comment states that the `lifecycle` object is always written complete.
- New pure module `modules/lifecycle/tool-status-policy.ts`:
  - `TRANSITIONS` and `canTransition`. Six lifecycle transitions; `disabled` never appears.
  - `executionPolicy(tool)`: `active` or no status executes. `degraded` executes with a warning. `deprecated`+`bit.stopped` fails fast with `TOOL_SOURCE_STOPPED` (temporary), any other deprecation with `TOOL_DEPRECATED`, and `disabled` with `TOOL_DISABLED`. An unrecognized status executes with a warning (fail-open). Messages are written for the calling LLM.
  - `isServableTool`, which `servableTools()` now delegates to.
  - `lifecycleFor{BitStopped,Reactivation,Degradation,Recovery}`: each starts from the previous object, removes only the markers of the state being left, and carries every other field forward.
- **Plan refinement (within D1/D5)**: the transition table adds `degraded → deprecated` on `bit.stopped`. A Bit that was degraded and then shuts down gracefully should get fail-fast tools, not warn-and-execute ones. The coordinator change that applies it is BL-006 work (`deprecateActiveTools` currently queries only `active`).
- The coordinator's existing Sprint 70 deprecate and reactivate writes now use the complete-object helpers. Reactivation previously wrote `{instanceId, reactivatedAt}` and dropped every other field. The 5 Sprint 70 coordinator and lifecycle suites pass unchanged.
- `tool.list` zod accepts `degraded`. `ToolGateway.listAvailableTools`, which has test callers only, now includes `degraded`, because degraded tools still execute; its test was updated.
- Tests: new `tool-status-policy.test.ts`. `mcp-servable-tools.test.ts` adds a degraded tool, now served on all three serving paths. That test fails against the old filter, which dropped `degraded`.

**Validation**: `npx tsc --noEmit` clean; ESLint clean on the changed files. `jest src/apps/tool-orchestrator-service`: 333 passed, 15 skipped, 0 failed, including the unchanged HealthUpdater/observer suites.

**Backlog**: BL-004 `todo → in-progress → done`.

---

## REQ-007 – BL-005 Bit heartbeat publishing
**Timestamp**: 2026-12-02T17:07:45Z – 2026-12-02T17:11:28Z
**Context**: Approved scope (REQ-003), D3, plus the REQ-005 correlationId finding.

**Changes** (`src/common/base-server.ts`):
- `publishLifecycleStarted()` resolves `heartbeatIntervalMs` before building `started`. It is 0 when the flag is off or `BIT_HEARTBEAT_INTERVAL_MS=0`, and is read through `readNumericSetting`. `started` advertises `heartbeatIntervalMs` only when heartbeats are on.
- `publishLifecycleStarted()` then starts a single `unref()`'d `setInterval`. It is idempotent, and it starts **even when publishing `started` failed**, so heartbeats can still reveal the Bit (the basis for BL-013). Because the timer lives in `publishLifecycleStarted()`, Bits that override `start()` (api-gateway) get heartbeats too.
- Ticks are skipped while the previous heartbeat is still publishing (no pile-up on a stalled bus) and after shutdown begins.
- `close()` makes stopping heartbeats its **first** step: it clears the timer and awaits any in-flight publish, bounded by `BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS`, before `stopped` is published. So no heartbeat from a process is published after its `stopped`.
- Heartbeat payload: base fields, `correlationId` `bit-<bit>-<instance>-heartbeat-<seq>`, `heartbeatIntervalMs`, and `metadata{uptime, health, toolCount}`. `health` comes from the `readinessCheck` that drives `/readyz`, which is now kept on the instance: `healthy` if it passes or is absent, `degraded` if it returns false, `unhealthy` if it throws or takes longer than the publish timeout.
- Logging: successful heartbeats log at debug. Failures log at warn on the first failure of a streak and on every 10th, at debug otherwise, and `bit_lifecycle.heartbeat_recovered` is logged at info. `started`/`stopped` logging is unchanged.

**Tests**: new `src/common/__tests__/base-server-heartbeat.test.ts`, 19 tests with fake timers on the Sprint 70 bus-mock pattern. The first run of the pile-up test hung in cleanup because `close()` correctly waited for a deliberately stuck publish. The test now closes while advancing time, which also proves `close()` is bounded by the publish timeout. A timing comment in that test was corrected too: the stuck publish starts at the first tick, t=1 s.

**Validation**: `npx tsc --noEmit` clean; ESLint clean. `jest src/common`: 51 suites passed (809 tests, 22 skipped), including the Sprint 70 lifecycle suite, the start-override source guard and the on-message ack guard.

**Backlog**: BL-005 `todo → in-progress → done`.

---

## REQ-008 – BL-006 heartbeat handler, liveness and recovery
**Timestamp**: 2026-12-02T17:11:45Z – 2026-12-02T17:16:53Z
**Context**: Approved scope (REQ-003), D2 and D5.

**Changes**:
- `BitRegistryDocument`:
  - `status` adds `degraded`.
  - Liveness fields: `heartbeatIntervalMs`, `lastHeartbeatAt`, `lastHeartbeatReceivedAt`, `health`, `uptimeMs`, `toolCount`.
  - History fields: `degradedAt`, `degradedReason`, `recoveredAt`.
- `handleHeartbeat` runs inside `runExclusive(bitName)` and performs **one** `bit_registry` merge, with no per-tool writes.
  - `lastHeartbeatAt` is the event time clamped to the orchestrator's clock. Using event time means a redelivered backlog after an orchestrator restart can't revive a dead Bit. Clamping means a Bit with a fast clock can't hide a later silence.
  - Clock-skew assumption: staging is a single Docker host. Cross-host deployments need NTP. `lastHeartbeatReceivedAt` is stored so delivery lag and skew can be diagnosed.
  - Ignored with a debug log and no write: self (via `selfName`, so `isSelf`'s warn doesn't fire every 30 s), unknown Bit, other instance, stopped instance, and a timestamp not newer than `lastHeartbeatAt`. Malformed heartbeats are rejected with the strict guard.
- Recovery (D5):
  - A heartbeat from the current instance of a `degraded` Bit sets it back to `active`, writing `recoveredAt` in the same merge. It restores exactly the tools with `degradedBy=heartbeat.timeout`, with complete lifecycle objects.
  - `started` from a new instance restores them too, alongside the Sprint 70 reactivation.
  - Deprecated and disabled tools, and degraded tools without the marker, are never touched.
- `started` records `heartbeatIntervalMs` when the Bit advertises it. The registry doc is fully replaced, so a restart drops the previous instance's liveness fields, and a pre-Sprint-71 Bit is never monitored.
- `stopped` now also deprecates heartbeat-degraded tools. This applies the BL-004 transition `degraded → deprecated` on `bit.stopped`.
- New `onToolTransitions(batch)` hook. It is called after each successful tool batch write (deprecate, reactivate, recover) with trigger, correlationId, target status, reason, and per-tool `from`/origin. It is fail-open (warns `bit_lifecycle.transition_observer_failed`). BL-008 wires cache invalidation and BL-009 wires events; it isn't wired in the service yet, so there is no behavior change.
- `tool-orchestrator-service.ts` subscribes to `internal.bit.heartbeat.v1` on queue `tool-orchestrator`, with explicit ack and ack in `finally`, under the **discovery** flag (D4: data accumulates before the monitor acts).
- Fake store fixture: adds `!=`, `in`, `<`, `<=`, `>`, `>=` (ISO values compared as timestamps, otherwise numbers, missing fields never match), and text-based `orderBy` (NULLS LAST asc), `limit` and `offset`, all mirroring `PostgresDocumentStore`. This was pulled forward from BL-007 because `stopped` now queries `status in [...]`.
- **Finding (affects BL-012)**: `PostgresDocumentStore` orders by `data->>'field'`, i.e. as **text**. That is chronological for ISO timestamps but not numeric (`'1000' < '200'`). Top-N by error rate or latency must sort in memory.

**Tests**:
- New `bit-lifecycle-coordinator-heartbeat.test.ts`, 17 tests:
  - one write per heartbeat
  - clamping
  - the duration log
  - each ignore rule
  - invalid payloads
  - recovery scope, with 5 untouched control rows
  - restart recovery with the expected transition batches
  - stop while degraded
  - heartbeat vs stopped races in both orders, and Bits running independently
  - observer fail-open
- `bit-lifecycle.test.ts`: heartbeat subscription and wiring, and the exact topic set updated.

**Validation**: `npx tsc --noEmit` clean. ESLint clean on the lifecycle module, `tool-orchestrator-service.ts` and `tool-gateway.ts`. `jest src/apps/tool-orchestrator-service` plus the on-message ack guard: 354 passed, 15 skipped, 0 failed.

**Backlog**: BL-006 `todo → in-progress → done`.

---

## REQ-009 – BL-007 heartbeat timeout monitor
**Timestamp**: 2026-12-02T17:17:55Z – 2026-12-02T17:21:08Z
**Context**: Approved scope (REQ-003), D4.

**Changes**:
- New `modules/lifecycle/heartbeat-monitor.ts`, a thin scheduler:
  - `start()` stores an `unref()`'d interval of `HEARTBEAT_CHECK_INTERVAL_MS`; `stop()` clears it.
  - `check()` queries `bit_registry` for `status == active`, then keeps Bits that advertise `heartbeatIntervalMs`.
  - Per-Bit timeout is `max(BIT_HEARTBEAT_TIMEOUT_MS, 3 × interval)`.
  - **Per-Bit startup grace**: a Bit is evaluated only once the monitor has run for that Bit's full timeout, which is stricter than a single global grace.
  - The last-seen time is `lastHeartbeatAt ?? startedAt`.
  - A run still in progress makes the next tick skip. A failure for one Bit is logged and doesn't stop the others.
- `BitLifecycleCoordinator.degradeIfSilent(bitName, {instanceId, baseTimeoutMs})` runs inside `runExclusive(bitName)`:
  - It re-reads the Bit and re-checks the instance, `status=active`, heartbeat capability and silence. Outcomes: `missing`, `changed`, `not-active`, `not-monitored`, `not-silent`.
  - If the Bit is still silent, it writes `bit_registry` `status=degraded` with `degradedAt` and a readable `degradedReason`, then batch-degrades **only active** tools with complete lifecycle objects.
  - It then notifies `heartbeat.timeout` transitions, reloads, and logs `bit_lifecycle.bit_degraded` at warn.
  - Because it shares the queue with heartbeat handling, a heartbeat that arrives first makes the monitor a no-op; one that arrives second recovers the Bit.
- `tool-orchestrator-service.ts`: `startHeartbeatMonitor` runs only when the lifecycle subscriptions were created (discovery flag on) **and** `ENABLE_TOOL_HEARTBEAT_MONITOR` is on. Settings are read via `readNumericSetting`. `close()` stops the monitor.
- **Small adjacent fix** (execution plan §2 baseline): the 60 s `loadToolsFromRegistry` interval was neither stored nor cleared. It is now stored, `unref()`'d and cleared in `close()`. No behavior change while running.

**Tests**:
- `heartbeat-monitor.test.ts`, 17 tests on the real coordinator and fake store: the formula, including a 3×-interval case; the `startedAt` fallback; legacy Bits skipped; active-only; grace, including a longer per-Bit grace; degradation scope with 4 untouched control rows and the complete lifecycle object; other Bits unaffected; idempotence; failure isolation; races in both orders, at the `check()` level, and against a restart registered meanwhile; timer, `unref` and stop; overlap skip.
- One test failed on its first run because of **its own setup**: the 180 s-timeout Bit was still in its startup grace. The code behaved as designed; the test now starts the monitor earlier.
- New `fake-document-store.test.ts` (10) proves fixture parity with Postgres for comparisons, `in`/`!=`, text `orderBy`, and offset/limit. This completes the BL-007 fixture criterion; the fixture code itself was added in REQ-008.
- `bit-lifecycle.test.ts` adds 3 wiring tests: flag off, start/stop, and the refresh interval being cleared.

**Validation**: `npx tsc --noEmit` clean; ESLint clean on the changed files. `jest src/apps/tool-orchestrator-service` plus the ack guard: 384 passed, 15 skipped, 0 failed.

**Backlog**: BL-007 `todo → in-progress → done`.

---

## REQ-010 – BL-008 execution status gate and cache invalidation
**Timestamp**: 2026-12-02T17:21:30Z – 2026-12-02T17:24:29Z
**Context**: Approved scope (REQ-003), D6.

**Changes**:
- `ToolGateway.execute`: a new step 3b runs after RBAC and before routing. It is the single choke point for SSE MCP (`:1733`), namespace endpoints (`:2099`), REST (`:518`) and compositions (`:221`), all verified to call `execute`.
  - With `ENABLE_TOOL_STATUS_ENFORCEMENT` on, it applies `executionPolicy(tool)`. `fail-fast` throws a `ToolUnavailableError` (`code`, `toolStatus`, `reason`, LLM-readable message), so no MCP client is fetched or called. `execute-with-warning` logs `tool_gateway.execute.degraded` at warn and executes; the result is never modified.
  - Gated failures go through the existing catch block, so `tool.invocation` (status `error`) and the legacy events are still emitted.
  - With the flag off, nothing changes.
- New `modules/gateway/tool-unavailable-error.ts` with `isToolUnavailableError`.
- `ToolGateway.invalidateTools(ids)` (via `LRUCache.delete`). `tool-orchestrator-service.ts` wires the coordinator's `onToolTransitions` to `handleToolTransitions`, which invalidates every tool in the batch. That covers every coordinator and monitor transition: deprecate, reactivate, degrade and recover.
- **Small adjacent changes, logged for review**:
  - `tool.update_config` now invalidates the updated tool. Previously RBAC and config changes waited up to 5 minutes; one line.
  - The REST endpoint maps `ToolUnavailableError` to **503** and adds `code`/`toolStatus` to the error body. Before this it would have returned 500, because the error text matches neither the "denied" nor the "not found" heuristics. Other errors are unchanged, which is tested.
- No MCP-path change was needed: errors thrown in an MCP tool handler already reach the client as an `isError` result carrying the message.

**Tests**:
- New `tool-gateway-status-gate.test.ts`, 12 tests:
  - active, and degraded (warns, result unmodified)
  - each fail-fast case: Bit-stopped, other deprecation, no-marker deprecation, disabled. Each asserts the typed error, the message, under 100 ms, and zero `getClient`/`callTool` calls.
  - invocation event emitted with status error
  - not-found unchanged
  - RBAC applied before the gate
  - flag off unchanged
  - cache TTL behavior with and without `invalidateTools`
- New `status-gate-wiring.test.ts`, 4 tests: batch invalidation, `update_config` invalidation, REST 503 with code and status, REST 500 unchanged.

**Validation**: `npx tsc --noEmit` clean; ESLint clean on the gateway module, the service and the tests. Jest over tool-orchestrator plus the composition REST, reflex and MCP-aggregation integration suites: 400 passed, 35 skipped, 0 failed.

**Backlog**: BL-008 `todo → in-progress → done`.

---

## REQ-011 – BL-009 tool lifecycle events
**Timestamp**: 2026-12-02T17:24:57Z – 2026-12-02T17:29:26Z
**Context**: Approved scope (REQ-003), D7.

**Changes**:
- New `modules/registry/tool-event-publisher.ts` (`ToolEventPublisher`):
  - `publishRegistered`.
  - `publishTransitionBatch`, which covers the backlog's "publishUpdated/publishDeprecated": one `deprecated` event per tool when the target is `deprecated`, otherwise one `updated` event with `changes[{field:'status', oldValue, newValue}]`.
  - `publishRemoved`.
  - Every payload is checked with `isToolLifecycleEventV1` before sending. Each publish is bounded by a timeout (`BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS`, default 3000) and fail-open (warns `tool_events.publish_failed`, never throws). A batch publishes in parallel, so a stalled bus costs one timeout per batch. The flag is checked on every call, so `bit.flags.set` can toggle it at runtime.
- **Emission points**:
  - **registered**: the registry adapter, after `registerTool` writes a **new** row. Re-discovery returns early and emits nothing. It is fire-and-forget, because bulk discovery of about 260 tools must not wait on a stalled bus; the publisher never throws.
  - **updated / deprecated**: `onToolTransitions` → `handleToolTransitions`, which invalidates the cache (BL-008) and then awaits the batch publish. That covers coordinator deprecate, reactivate and recover, and monitor degrade. The correlationId is the triggering Bit event's (`bit-…-stopped`, `bit-…-heartbeat-N`) or `heartbeat-timeout-<bit>-<instance>-<ms>`.
  - **removed**: a new `ToolRegistry.setRemovalObserver`. `deleteTool(id, ctx?)` reads the row (only when observed), deletes, then notifies with origin and cause. It does nothing if the row didn't exist, and it is fail-open. Causes: composition admin delete (`admin`/`admin`), `resolveConflict` (`dedupe`), and the legacy-id migration in `importBitTools` (`discovery`, "legacy id migrated to …"). The service's `handleToolRemoved` invalidates the cache and publishes.
- `IToolRegistry.deleteTool` gains an optional `ctx`, which is backward compatible. `ToolRemovalContext` and `ToolRemovalObserver` were added to `registry/interfaces.ts`.
- **Not emitted, per D7 scope**: composition (re)registration, because `loadCompositions` re-upserts every composition on every boot, so events would be noise rather than new-tool signals. Schema or description changes are out of scope (plan §4).

**Tests**:
- `tool-event-publisher.test.ts`, 14 tests:
  - payloads for each type, validated with both the guard and ajv against `tool-lifecycle-event.v1.json`
  - an explicit check that a heartbeat timeout produces `updated` and not `deprecated`
  - restart and heartbeat recovery
  - flag off: zero publisher calls
  - fail-open on rejection and on hanging publishes (parallel, bounded)
  - guard-invalid payloads never sent
  - end to end with the real coordinator: degrade → recover → stop yields exactly one event per affected tool per transition, with the registry already updated when each event is published; the disabled tool is excluded; a failed write publishes nothing
- `tool-registry-removal.test.ts`, 7 tests: notified after delete with origin, caller cause, missing row, observer failure, delete failure, dedupe cause, no pre-read without an observer.
- `bit-lifecycle.test.ts`, 6 tests: adapter new-row/re-discovery/failed-write cases and service wiring, including the real publisher's prefix, topic and attributes.
- Two test-side mistakes were fixed before green: a stray `registeredBy: undefined` matcher, and a hard-coded service name.

**Validation**: `npx tsc --noEmit` clean; ESLint clean. Jest over tool-orchestrator, composition REST/e2e and the ack guard: 427 passed, 36 skipped, 0 failed.

**Backlog**: BL-009 `todo → in-progress → done`.

---

## REQ-012 – BL-010 metrics tracker, error categorization, migration 035
**Timestamp**: 2026-12-02T17:29:49Z – 2026-12-02T17:34:09Z
**Context**: Approved scope (REQ-003), D8.

**Changes**:
- `migrations/035-create-tool-execution-metrics.sql`: `tool_execution_metrics` and `tool_metrics_aggregates` in the generic `(id, data jsonb, created_at, updated_at)` shape.
  - Expression indexes on `(data->>'toolId', data->>'timestamp')`, `(data->>'timestamp')` and `(data->>'lastUpdated')`. They match the store's `data->>'field'` SQL.
  - The file documents that the `::timestamp` comparison itself can't be indexed (the cast isn't immutable). The per-tool query is served by the toolId prefix, and the prune is a daily scan.
  - Idempotent and additive, with apply and rollback commands in the header.
- `modules/metrics/error-categorizer.ts`: 8 categories (`tool_unavailable`, `tool_error`, `permission_denied`, `timeout`, `network`, `schema_validation`, `not_found`, `unknown`).
  - Rules run in order against the gateway's real error strings and the MCP SDK codes (-32001/-32601/-32602). The `AbortError`/`ZodError` names are recognized.
  - `MCP Tool Error:` is checked before the generic patterns: the tool ran and reported failure, even if its own text says "timeout" or "not found".
- `modules/metrics/tool-metrics-tracker.ts`:
  - `recordExecution` writes one row and **never rejects**. Rows hold toolId, status, origin, outcome, latency, the categorized `errorType`, `errorMessage` truncated to 500 characters, a timestamp, and metadata (userId, correlationId, modelId). Args and results are never stored.
  - Recorded tools are marked dirty. `flushDirty` (on an `unref`'d timer) recomputes each dirty tool at most once per `TOOL_METRICS_AGGREGATE_INTERVAL_MS`.
  - `recomputeAggregate` runs one bounded query: toolId, timestamp ≥ the oldest bucket, newest first, `limit maxRowsPerAggregate` (default 20000, with a `truncated` flag). It then calls the pure `computeAggregate`.
  - Aggregate math: `errorRate = (error + unavailable) / (success + error + unavailable)`. Denials are counted but excluded. **Latency statistics use only success + error**, because 0 ms fail-fast refusals and denials would skew them. Percentiles are nearest-rank. There are 7 UTC daily buckets, oldest first, with empty days included, plus a 1-hour current window. The error breakdown covers 7 days.
  - `getAggregate` recomputes on read when the aggregate is missing, stale or dirty, and returns null when there is no data. Also exposed: `getCurrentErrorRate`, `getHistoricErrorRates`, `listAggregates`.
  - `pruneOnce` deletes rows older than `TOOL_METRICS_RETENTION_DAYS` in pages (500 per page, 200 pages per run, the next run continues). The first prune is 5 minutes after start, then daily.
- **Fixture parity fix**: `PostgresDocumentStore` adds `LIMIT`/`OFFSET` only when they are truthy (`if (options.limit)`), so `limit: 0` means no limit. The REQ-008 fixture treated 0 as an empty result. Fixed, and its test now asserts the Postgres behavior.
- The tracker is not wired into the service yet; that is BL-011.

**Staging (allowed dry run, no persisted change)**: migration 035 ran inside `BEGIN … ROLLBACK` as the `bitbrat` user. It created 2 tables and 5 indexes (3 expression indexes and 2 primary keys). After `ROLLBACK`, `to_regclass` returns NULL for both tables.

**Tests**:
- `error-categorizer.test.ts`, 24 cases on real messages.
- `tool-metrics-tracker.test.ts`, 17 tests:
  - nearest-rank cases
  - 40 successes/10 failures giving errorRate 0.2 with p50 25, p95 48, p99 50 and avg 25.5 (hand-checked), plus a 60/40 breakdown
  - denied and unavailable semantics
  - daily buckets and window edges
  - empty input
  - row shape, truncation, categorization, never-rejects
  - end-to-end 40/10 through `flushDirty`
  - throttling
  - the bounded query shape and the truncated flag
  - read-through freshness
  - per-tool failure isolation
  - prune paging (1200 rows in 3 pages) with a page cap that continues on the next run, and prune failure
  - timers (`unref`, idempotent start, stop)

**Validation**: `npx tsc --noEmit` clean; ESLint clean. Jest over metrics and lifecycle: 131 passed.

**Backlog**: BL-010 `todo → in-progress → done`.

---

## REQ-013 – BL-011 metrics recording in ToolGateway.execute
**Timestamp**: 2026-12-02T17:35:06Z – 2026-12-02T17:37:14Z
**Context**: Approved scope (REQ-003), D8.

**Changes**:
- `ToolGateway.execute` tracks the outcome and records exactly one metric in `finally`, whenever the tool was found:
  - `success`
  - `error`: thrown errors, **and results with `isError: true` that weren't thrown**, which are recorded as `errorType: tool_error`. The result is returned unchanged.
  - `denied`: RBAC denial, **or an unknown `modelId`**. The request was rejected before execution, so it isn't a signal about the tool's reliability; the categorizer labels it `not_found`.
  - `unavailable`: refused by the status gate.
  - The record carries `toolStatus` at execution time, origin, latency, userId, correlationId and modelId.
  - Tool-not-found is not recorded (nothing to attribute); logs only, as before.
- Recording is fire-and-forget: not awaited, and guarded against both rejections and synchronous throws (warn `tool_gateway.metrics_record_failed`). It can't delay or change a result or error. The flag (`ENABLE_TOOL_EXECUTION_METRICS`) is checked per execution; off means the recorder is never called.
- `ToolMetricsTracker` (BL-010 adjustments): an optional `errorType` override, and denials are categorized from their error, falling back to `permission_denied`.
- `tool-orchestrator-service.ts`: the tracker is created and connected via `setMetricsRecorder` at setup.
  - Its aggregation and retention timers start only when the flag is on at startup, because they query the migration 035 tables. If the flag is switched on at runtime, rows are still recorded and aggregates are computed on read.
  - `close()` stops the tracker.

**Tests**:
- New `tool-gateway-metrics.test.ts`, 13 tests: each outcome; degraded status recorded; not-found not recorded; a pending write doesn't block `execute`; rejected and throwing recorders leave the result and error unchanged; flag off; and **end to end through the real tracker: 40 successful and 10 failing executions give errorRate 0.2** with a `tool_error` breakdown.
- `status-gate-wiring.test.ts`: 2 more (settings come from env, and `close()` stops the timers).

**Validation**: `npx tsc --noEmit` clean; ESLint clean. Jest over tool-orchestrator plus the composition REST/e2e, reflex, MCP-aggregation and ack-guard suites: 484 passed, 44 skipped, 0 failed.

**Backlog**: BL-011 `todo → in-progress → done`.

---

## REQ-014 – BL-012 tool.metrics read tool (P2)
**Timestamp**: 2026-12-02T17:37:31Z – 2026-12-02T17:39:20Z
**Context**: Approved scope (REQ-003: P2 items kept), D9.

**Changes**:
- `tool.metrics` is registered on tool-orchestrator. It is platform-only because the service's `mcp.exposure` is `platform-only`. It is tagged `scopes: ['bit:read']`, the existing read-scope name; scopes are metadata and aren't enforced anywhere today.
  - **With `toolId`**: returns `{mode:'tool', toolId, aggregate}`. The full aggregate, including the 7-day history, is recomputed first when stale. An unknown tool returns `aggregate: null`, not an error.
  - **Without `toolId`**: returns the top N tools (default 10, max 50) by current `errorRate` or `p95LatencyMs`. Default order is `desc` (worst first), and only tools with at least `minExecutions` (default 10) in the current hour are ranked. Only the selected tools are refreshed when stale, so one call recomputes at most N aggregates; the list is then ranked again. The output is compact: current window, top 3 error types, `lastUpdated`.
- New `modules/metrics/metrics-query.ts` (`selectTopTools`, `summarizeAggregate`). Ranking happens **in memory**, because the store orders numbers as text (REQ-008 finding). Ties are broken by more executions, then by toolId.
- The input is a zod schema: integer `limit` 1–50, enum `sortBy`/`order`, non-empty `toolId`, `minExecutions` ≥ 0.

**Tests**: new `tool-metrics-tool.test.ts`, 11 tests. They use the real tracker over the fake store:
- ranking by error rate
- numeric p95 ranking (900 above 50 ms; 1000 above 200 in the helper)
- asc order, limit, minExecutions and the cap
- the toolId and unknown-toolId modes
- refresh after aggregates go stale
- zod rejections (limit 0, 51, 2.5; bad sortBy; empty toolId; negative minExecutions)
- a clear error when the tracker isn't initialized
- read-scope registration

**Validation**: ESLint clean. Jest over tool-orchestrator, MCP-aggregation and composition REST: 494 passed, 29 skipped, 0 failed.

**Backlog**: BL-012 `todo → in-progress → done`.

---

## REQ-015 – BL-013 heartbeat-driven self-healing (P2)
**Timestamp**: 2026-12-02T17:40:02Z – 2026-12-02T17:42:42Z
**Context**: Approved scope (REQ-003: P2 items kept), execution plan §3 self-healing note.

**Changes**:
- Contract (additive):
  - `instanceStartedAt` (ISO) on `started` and `heartbeat`. It is set from `lifecycleStartedAt` and not sent on `stopped`. The guard rejects empty or unparseable values, and the schema has `format: date-time`.
  - `mcpAuth` on heartbeats, under the same condition as `started`.
  - **Gap found while implementing**: a promoted heartbeat recreates the MCP server record, and without `mcpAuth` a token-protected Bit would get a record the RegistryWatcher can't authenticate with. The token value is never sent; this is tested.
- Coordinator `applyHeartbeat`:
  - **Unknown Bit**: promote when `canPromote` (`mcpExposure: none`, or `mcpEndpoint` present); otherwise ignore as `unknown`.
  - **Different instance**: promote only when it is **strictly newer** (`instanceStartedAt > registered startedAt`). An older instance, an equal timestamp, or a missing `instanceStartedAt` is ignored as `stale`.
  - `promoteHeartbeat` builds a synthetic `started` with the same instanceId, correlationId `bit-<bit>-<instance>-started`, timestamp from `instanceStartedAt`, the interval, `mcpAuth`, and `mcpCapabilities.tools` from `toolCount`. It runs `applyStarted` inside the caller's `runExclusive`, so registry, server record, restart detection, reactivation and recovery all happen. It then writes the heartbeat's liveness fields and logs `bit_lifecycle.heartbeat_promoted` (`why`: `unknown-bit` | `newer-instance`).
  - If the real `started` arrives late it is a `duplicate`, because the instanceId is the same.
- `topic-catalog.md`: heartbeat extra fields and the self-healing rule.
- Behavior change to a BL-006 test, intended by the plan: "unknown Bit is ignored" now applies only to heartbeats that can't be promoted. The test uses a heartbeat without `mcpEndpoint`.

**Tests**:
- New `bit-lifecycle-coordinator-self-healing.test.ts`, 10 tests: unknown Bit (registry, server record with auth reference, log); newer instance as a restart with reactivation and recovery; older, equal and missing `instanceStartedAt` ignored; exposure `none` (no server record); missing endpoint not promoted; self never promoted; late real `started` is a duplicate; subsequent heartbeats recorded normally.
- `base-server-heartbeat.test.ts` +2: same `instanceStartedAt` on started and heartbeat, none on stopped; `mcpAuth` on heartbeat, token absent.
- Guard and schema tests +3.

**Validation**: `npx tsc --noEmit` clean; ESLint clean. `jest src/apps/tool-orchestrator-service src/common`: 1314 passed, 37 skipped, 0 failed. `jest src/types`: 54 passed.

**Backlog**: BL-013 `todo → in-progress → done`. All implementation items (BL-001 to BL-013) are now done. Next: BL-014 documentation.

---

## REQ-016 – BL-014 documentation and BL-015 validation script
**Timestamp**: 2026-12-02T17:42:47Z – 2026-12-02T17:50:23Z
**Context**: Approved scope (REQ-003). Committed together per execution plan §6.

**BL-014 (documentation)**:
- New section in `documentation/guides/tool-orchestrator.md`: "Tool Reliability: Heartbeats, Degradation, Status Enforcement, Events, Metrics". It covers:
  - flags and settings tables
  - Bit-side heartbeat behavior
  - the heartbeat outcome table, the monitor and recovery
  - the status state machine (mermaid diagram plus table)
  - execution behavior per status, with enforcement on and off
  - the tool event emission map
  - the metrics schema, formula and query guide (`tool.metrics` examples, read-only SQL, the text-ordering caveat)
  - log keys, the enable order, and rollback, including the monitor-before-lifecycle-flag order and the degraded-reset SQL
  - Sprint 71 known limitations
- Also updated: TOC, Key Features, "What clients see" (degraded is served), the Data table (new fields and the metrics collections), and the Sprint 70 limitations (crash detection is now addressed).
- The rollback SQL was validated on staging with `EXPLAIN` in a read-only session. It planned with the status index; 0 rows would change; nothing was executed.
- `planning/sprint-71-ygjyxw/README.md`: deliverables with commits, flags, D1–D10, the refinements recorded during implementation (with turn references), testing, rollback, follow-ups.
- `planning/sprint-71-ygjyxw/check-doc-links.js`: a relative link and GitHub-anchor checker.
  - 32 links checked; every Sprint 71 link resolves.
  - **5 links were already broken at the base commit `53b1966d`** (4 in the guide's Related Documentation, 1 in the catalog). This was verified by running the checker on the base versions. They are allow-listed as `KNOWN` warnings, not fixed (out of scope).

**BL-015 (validation)**: `planning/sprint-71-ygjyxw/validate_deliverable.sh`
- Checks:
  - dependencies (`--install` runs `npm ci`; otherwise it verifies `node_modules` isn't older than the lockfile)
  - artifacts
  - contracts: 5 topic constants and 2 guards; 5 topics in `architecture.yaml` and the catalog; 4 flags present and default false; flags and settings not required env keys; both schemas compiled with ajv; migration 035 idempotent; backlog statuses valid, with evidence on `done` items
  - doc links, build, `brat config validate`
  - ESLint on **every TS file changed since the base** (37)
  - targeted Sprint 71 suites and the full `npx jest`
  - warnings for agent-dev e2e residue
- It documents that the runtime and deploy-dry-run steps are replaced by the staging E2E, because `--dry-run` is not side-effect-free on remote contexts.
- **Defect caught in the script itself**: macOS ships bash 3.2, which has no `mapfile`. The first quick run printed `mapfile: command not found` and still reported PASSED, because the ESLint step was silently skipped. Fixed with a bash 3.2-compatible read loop, plus an `ERR` trap so unexpected errors count as failures. Rerun: ESLint ran on 37 files and passed.
- **Negative test**: `SPRINT_BASE=HEAD` gives "no TypeScript changes found", **exit 1**.
- **Full run** (at `d7a4d53c` plus these docs): **Passed 47, Failed 0, Warnings 0, exit 0**, including the full `npx jest`. `git status` was identical before and after, so there was no agent-dev residue this time. The script keeps per-step logs only on failure, so suite and test counts for the full run weren't captured.

**BL-016 preparation (read-only)**:
- `gcloud auth print-access-token` **fails**: "Reauthentication failed. cannot prompt during non-interactive execution." The staging pre-deploy hook needs it, so the human must run `gcloud auth login` interactively before any staging deploy.
- Staging `LOG_LEVEL` is `debug` (`env/staging/global.yaml`), so the `bit_lifecycle.heartbeat_recorded` duration logs for the p95 measurement reach Loki without a runtime change.

**Backlog**: BL-014 `todo → in-progress → done`; BL-015 `todo → in-progress → done`.

---

## REQ-017 – BL-016 staging deploy plan (awaiting human confirmation)
**Timestamp**: 2026-12-02T17:51:12Z
**Context**: BL-016's dependencies are done (BL-001, BL-015). Staging is shared, so per the execution plan §8 and standing guidance, nothing is written to staging until the human confirms this plan. BL-016 is `blocked`.

**Blockers (human)**:
1. Confirm the plan below.
2. Run `gcloud auth login` interactively. The local token refresh fails, and every staging `bit deploy` runs `.brat/hooks/staging/pre-deploy-gcp-auth.sh`.
3. Decide on heartbeat retention (REQ-004). `BITBRAT` retains `staging.>` without limit, and heartbeats add about 55k msgs/day (about 27–38 MB/day). Options:
   - (a) accept for now and record a follow-up;
   - (b) `BIT_HEARTBEAT_INTERVAL_MS=60000` on staging, which halves the volume, makes the timeout 180 s, and pushes detection to about 240 s;
   - (c) set a stream `max_age` (infra change, needs a scope amendment).

**Proposed plan** (all from this worktree):
1. Apply migration 035 on staging: `docker exec -i bitbrat-staging-postgres-1 psql -U bitbrat -d bitbrat -v ON_ERROR_STOP=1 < migrations/035-create-tool-execution-metrics.sql`. It is additive and idempotent, and was dry-run in REQ-012.
2. Add `ENABLE_TOOL_HEARTBEAT_MONITOR`, `ENABLE_TOOL_STATUS_ENFORCEMENT`, `ENABLE_TOOL_LIFECYCLE_EVENTS` and `ENABLE_TOOL_EXECUTION_METRICS` (all `true`) to the worktree's git-excluded `env/staging/tool-orchestrator.yaml`. Heartbeats use the existing `ENABLE_BIT_LIFECYCLE_EVENTS: true` in `global.yaml`. Retention option (b) would add `BIT_HEARTBEAT_INTERVAL_MS: 60000` to `global.yaml`.
3. Deploy with `npm run brat -- bit deploy --all --loki --context staging`. It takes about 9 minutes and recreates every container, including postgres, NATS and redis.
4. Run the scenarios from execution plan §8. Evidence goes in `verification-report.md`; verification queries are read-only psql, Loki and NATS.
   - S1: 10-minute healthy window. Heartbeats about every 30 s, `lastHeartbeatAt` advancing, 0 degraded, p95 `heartbeat_recorded.durationMs`.
   - S2: `docker kill bitbrat-staging-utility-1` (SIGKILL). Utility and its active tools become `degraded` within 150 s; one `tool.updated.v1` per tool; other Bits unaffected.
   - S3: execute a utility tool while degraded: `warn` logged, metric row with `toolStatus=degraded`.
   - S4: `docker start bitbrat-staging-utility-1`. Restart detected, tools `active`, `tool.updated.v1` per tool.
   - S5: `docker stop bitbrat-staging-scheduler-1`. Tools `deprecated`, one `tool.deprecated.v1` each; executing one fails fast in under 100 ms with no MCP call; `docker start` reactivates them.
   - S6: 40 successful and 10 failing executions of one tool via tool-orchestrator `POST /v1/tools/:tool` from inside the staging network. `errorRate` 0.2, read back through `tool.metrics`.
   - S7: `docker restart bitbrat-staging-tool-orchestrator-1`. No degradation during the grace period; self-heartbeats skipped; 0 rows with origin `tool-orchestrator` (`importedAt` check).
   - S8: `message_send` `@BitBrat` on platform `api` gets a reply; llm-bot's tool count is compared with the 288 baseline.
5. End state: the flags stay on and migration 035 stays on staging, unless the human says otherwise. The flag overlay is copied back to the main checkout only with separate approval (as in Sprint 70 REQ-012).

## REQ-018 – Amendment: expire heartbeat messages in JetStream (BL-018)
**Timestamp**: 2026-12-03T01:41:33Z
**Human**: "Dig in to how NATS is set up and let's get at least an expirery set up. We are NOT comfortable with 55,000 heartbeat messages a day if they are persistent."

**Interpretation**: This settles REQ-017 blocker 3. Option (a), accepting unbounded heartbeats, is rejected: heartbeats must not be kept persistently. It is a scope amendment (AGENTS.md §2.4.1), recorded as new backlog item BL-018, which BL-016 now depends on. The human directed the work, so it proceeds now. It reaches staging only through the BL-016 deploy, which still waits on blockers 1 and 2 (plan confirmation, `gcloud auth login`).

**Findings** (read-only on staging, 2026-12-03T01:38Z: `/varz` and `/jsz` on the monitoring port, `nats stream subjects`, `nats consumer report` via nats-box):
- Server: NATS 2.15.3, from `nats:2-alpine` in the checked-in `infrastructure/docker-compose/docker-compose.{local,staging}.yaml`. The `nats:2.10-alpine` image and `config.retention: 604800` (7 days) declared in `architecture.yaml` (`executionContexts…messaging`) are not used by any deploy path.
- Stream: one stream, `BITBRAT` (subjects `staging.>`). It was created 2026-11-25T20:17:39Z by `ensureStream()` in `src/services/message-bus/nats-driver.ts`, which calls `jsm.streams.add({ name, subjects })` and takes server defaults:
  - retention `limits`, `max_age` 0, `max_msgs` and `max_bytes` -1;
  - file storage, `discard: old`;
  - `allow_msg_ttl` false.
  - The driver never updates a stream that already exists.
- Contents: 153,208 messages, 200.6 MB, back to 2026-11-25T20:17:39Z (about 7 days, about 21.9k messages/day). The largest subjects are:
  - `staging.internal.persistence.snapshot.v1` (51,782)
  - `staging.internal.ingress.v1` (48,831)
  - `staging.internal.router.dlq.v1` (48,794)
- Consumers: 93, all with 0 unprocessed and 0 ack-pending.
- New durable consumers use deliver policy `all`, so the first heartbeat consumer would replay every heartbeat still in the stream.

**Decision** (LLM, within the human's direction): use JetStream per-message TTL (NATS 2.11+) on heartbeats only, not a stream-wide `max_age`:
- Heartbeats are published with a `Nats-TTL` header of max(300 s, 3 × interval), which is 300 s at the default 30 s interval. That keeps at most about 10 heartbeats per Bit (about 190 across about 19 Bits), instead of adding about 55k a day without limit.
- The NATS driver turns on `allow_msg_ttl` for `BITBRAT` only when a publish asks for a TTL, and only if it is not already on. It changes nothing else in the stream config. Other topics keep their current retention.
- If the server cannot turn it on (NATS older than 2.11, or an error), heartbeats are published without a TTL and a warning is logged. Heartbeats stay fail-open because liveness matters more than retention.
- A stream-wide `max_age` would also bound the other ~22k messages a day, matching the 7 days `architecture.yaml` declares. It changes retention for every event on shared staging, so it is a separate decision for the human and is not implemented here.

**Backlog**:
- BL-018 added (todo → in-progress).
- BL-016 revised: it now depends on BL-018, and blocker 3 is resolved by BL-018.

## REQ-019 – BL-018 implemented and verified
**Timestamp**: 2026-12-03T01:51:33Z
**Context**: LLM progress within REQ-018. Implementation commit `2f419729`.

**Before coding: raw probe** against local throwaway servers (`nats:2.15.3-alpine` and `nats:2.10-alpine`, ports 14222/14223, stopped afterwards):

| Check | NATS 2.15.3 | NATS 2.10.29 |
|---|---|---|
| `Nats-TTL` publish before `allow_msg_ttl` | rejected, API error 10166 "per-message ttl is disabled" | accepted; header ignored |
| `streams.update({allow_msg_ttl:true})` on a stream created like staging's | ok; config diff only `allow_msg_ttl` and metadata `_nats.req.level` 0→1 | "ok", but the field is dropped |
| `Nats-TTL` values `2s` and `2` | message gone after 3.5 s; a durable that never read it shows `num_pending` 0 | kept |
| Turning `allow_msg_ttl` off again | rejected: "message ttl status can not be disabled" | n/a |
| 10 concurrent enable updates | all succeed | all succeed |

**Implementation**:
- `PublishOptions.ttlSeconds` (`src/services/message-bus/index.ts`).
- NATS driver: `ensureMessageTtl()` and the `Nats-TTL` header. It checks the config the server returns (that is how a 2.10 server is detected), shares one attempt among concurrent publishes, backs off 60 s after a failure, and re-enables and resends once on error 10166.
- Noop and Pub/Sub accept the option and ignore it.
- `heartbeatMessageTtlSeconds()` = max(300 s, 3 × interval); `base-server.ts` passes it for heartbeats only.

**Verification**:
- Unit tests:
  - new `src/services/message-bus/__tests__/nats-driver-message-ttl.test.ts` (15 tests);
  - `base-server-heartbeat.test.ts` +2 (TTL 300 s on heartbeats only; 600 s at a 200 s interval);
  - `feature-flags-sprint71.test.ts` +1 (TTL formula).
- `planning/sprint-71-ygjyxw/verify-nats-message-ttl.js` runs the compiled driver against real servers:
  - 2.15.3, `--expect ttl`: 8/8 PASS. Stream created like staging's; `allow_msg_ttl` enabled with no other setting changed; heartbeat stored with `Nats-TTL: 2s` and expired; the other message kept; disabling refused. `nats.stream.msg_ttl_enabled` logged once.
  - 2.10, `--expect fallback`: 6/6 PASS. Config unchanged; heartbeat published without a TTL and kept; one `nats.stream.msg_ttl_unavailable` warning.
  - Guard: `--url nats://staging.bitbrat.lan:4222` → refused, exit 2.
- `NATS_VERIFY_URL=nats://localhost:14222 validate_deliverable.sh` (full run, including full jest and the real-server check): Passed 52, Failed 0, Warnings 1. The warning is the known agent-dev e2e residue in `.brat/ephemeral-contexts.yaml`, restored with `git restore`; otherwise git status was unchanged.

**Effect on the BL-016 deploy plan (REQ-017 step 3)**:
- The first heartbeat after the deploy makes a Bit turn on `allow_msg_ttl` for staging's `BITBRAT` stream.
- This is permanent: from then on the stream needs NATS 2.11+. Staging runs 2.15.3 from `nats:2-alpine`.
- No other stream setting changes, and existing messages are untouched.
- Added BL-016 checks, read-only via nats-box:
  - `nats stream info BITBRAT` reports per-message TTL allowed;
  - after 10 minutes, `staging.internal.bit.heartbeat.v1` holds at most about 10 × the number of heartbeating Bits;
  - `nats.stream.msg_ttl_enabled` appears in Bit logs, and `msg_ttl_unavailable` does not.

**Backlog**: BL-018 in-progress → done. BL-016 acceptance revised (heartbeat retention checks); BL-016 stays blocked on the human (plan confirmation, `gcloud auth login`).

## REQ-020 – Amendment: 7-day retention for the whole bus (BL-019)
**Timestamp**: 2026-12-03T04:34:33Z
**Human**: "I've authenticated to gcloud. and let's get the 7 day retention limit in place across the board"

**Interpretation**:
- REQ-017 blocker 2 is resolved: `gcloud auth print-access-token` succeeds locally (checked 2026-12-03T04:34Z; token not recorded).
- Scope amendment (AGENTS.md §2.4.1): every message on the bus gets a 7-day retention limit, not only heartbeats. Recorded as BL-019; BL-016 now depends on it.
- REQ-017 blocker 1 still stands. The deploy plan changes again (below), so it is presented again for confirmation before any staging write.

**Decision** (LLM, within the human's direction):
- The NATS driver creates `BITBRAT` with `max_age` 7 days and sets `max_age` on an existing stream whose value differs. 7 days is the 604800 s that `architecture.yaml` declares (`infrastructure.docker.messaging.config.retention`) and matches `PERSISTENCE_TTL_DAYS: 7`. A unit test keeps the code default and `architecture.yaml` in step, because Bits do not read `architecture.yaml` at runtime.
- Optional override `NATS_STREAM_MAX_AGE_SECONDS`. It cannot turn the limit off; an invalid value falls back to 7 days with a warning.
- Race with BL-018: nats.js `streams.update()` re-reads the stream and sends the whole config back. Two Bits starting together could otherwise undo each other (a TTL update carrying `max_age` 0, or a `max_age` update carrying `allow_msg_ttl` false). So the TTL update also writes `max_age`, and a failed `max_age` update is retried once with a fresh read. The server refuses to turn `allow_msg_ttl` off, so a stale write fails instead of undoing it.
- Pub/Sub: the driver creates subscriptions with the default message retention, which is 7 days. No change.
- `tools/init-nats-streams.ts` (unprefixed per-domain streams, already `max_age` 24 h) is not used by any deploy path; unchanged.

**Effect on staging** (only through the BL-016 deploy): the first Bit that starts sets `BITBRAT` `max_age` to 7 days, and NATS immediately deletes every message older than 7 days (stream data starts 2026-11-25T20:17:39Z). All 93 consumers were caught up at the REQ-018 check, so no unprocessed message is lost. Event history stays in Postgres (`PERSISTENCE_TTL_DAYS: 7`).

**Backlog**: BL-019 added (todo → in-progress). BL-016 depends on BL-019; blocker 2 cleared, blocker 1 remains.

## REQ-021 – BL-019 implemented and verified; amended staging deploy plan
**Timestamp**: 2026-12-03T04:46:21Z
**Context**: LLM progress within REQ-020. Implementation commit `405673ba`.

**Implementation** (`src/services/message-bus/nats-driver.ts`):
- `ensureStream()` creates `BITBRAT` with `max_age` 7 days, or sets it on an existing stream whose `max_age` differs (`nats.stream.max_age_updated`, info, `fromSeconds`/`toSeconds`). Nothing else in the stream changes.
- `DEFAULT_STREAM_MAX_AGE_SECONDS` = 604800; a unit test checks it against `architecture.yaml` `infrastructure.docker.messaging.config.retention`.
- `NATS_STREAM_MAX_AGE_SECONDS`: whole seconds, 120 to 31536000. Anything else falls back to 7 days with `nats.stream.max_age_invalid` (warn).
- Races: the BL-018 TTL update also writes `max_age`; a failed `max_age` update is retried once (`nats.stream.max_age_retry`, debug). A failure after the retry logs `nats.stream.ensure_failed`; publishing continues and the next publisher or subscriber tries again.
- Docs: NATS technical architecture §1.1, environment-variables reference, topic catalog (bus-wide retention line), tool-orchestrator guide (heartbeat section, log keys, limitation), sprint README; `architecture.yaml` comment at the declared retention.

**Verification**:
- Unit: new `nats-driver-stream-retention.test.ts` (21 tests: create; correct 0 and 30 days; leave 7 days alone, once per process; 4 valid and 8 invalid overrides; both read-modify-write races; failing update never blocks publishing; no `BUS_PREFIX`; `architecture.yaml` parity). Mutation check: removing `max_age` from the TTL update, or removing the retry, makes the matching race test fail. `nats-driver-message-ttl.test.ts` updated (the TTL update now carries `max_age`); 15/15.
- Real servers (`verify-nats-message-ttl.js`, throwaway local `nats:2.15.3-alpine` and `nats:2.10-alpine`, stopped afterwards):
  - 2.15.3 `--expect ttl`: 13/13 PASS. On a stream created like staging's, only `max_age` (0 → 604800 s), `allow_msg_ttl` and metadata `_nats.req.level` changed; heartbeat expired; other message kept; disabling TTL refused; 5 rounds × 8 concurrent processes all ended at 7 days with TTL on and no failed update; applying `max_age` deleted the older message and kept the newer one. `nats stream info` shows `Maximum Age: 7d0h0m0s`.
  - 2.10.29 `--expect fallback`: 10/10 PASS (only `max_age` changed; TTL fallback as in BL-018).
  - In the race rounds the retry path was not hit (one process set `max_age` before the others read the stream); it is covered by the unit test, and the real server's refusal to turn `allow_msg_ttl` off, which makes a stale write fail rather than undo it, is checked above.
- `NATS_VERIFY_URL=nats://localhost:14222 validate_deliverable.sh`: first run Passed 55, Failed 1, Warnings 1. The failure was the timing micro-benchmark `performance.test.ts` "cache hit performance" in the targeted step (cache hit 0.051 ms vs limit 0.037 ms); it passed in the same run's full jest and 5/5 standalone; this change does not touch that code. Warning: known agent-dev residue, restored. Second run: **Passed 56, Failed 0, Warnings 0**.

**Staging measurement** (read-only, 2026-12-03T04:42Z, `/jsz` and `$JS.API.STREAM.MSG.GET` with `start_time`, sequence and time only): `BITBRAT` holds 157,756 messages (205.1 MB), sequences from 1 (2026-11-25T20:17:39Z), `max_age` 0, `allow_msg_ttl` false, 93 consumers. 7,812 messages are older than 7 days now (first message after 2026-11-26T04:45Z is seq 7813); about 1,500 more cross the 7-day line each hour, so about 8–10k will be deleted at deploy time.

**Amended staging deploy plan** (REQ-017 with REQ-019 and this entry; needs human confirmation):
1. Migration 035 on staging (additive, idempotent; dry-run in REQ-012).
2. The four Sprint 71 flags in the worktree's git-excluded `env/staging/tool-orchestrator.yaml`.
3. `npm run brat -- bit deploy --all --loki --context staging` from this worktree (about 9 minutes, recreates every container including postgres, NATS and redis). The first Bits to start change the `BITBRAT` stream:
   - `max_age` 0 → 7 days: NATS deletes the messages older than 7 days at once (about 8–10k, Nov 25 20:17Z to about Nov 26 05:xxZ), then keeps a rolling 7 days.
   - `allow_msg_ttl` on: permanent; the stream then needs NATS 2.11+ (staging runs 2.15.3).
   - Redeploying older code later does not undo either setting (older drivers never update an existing stream). `max_age` can be changed back by hand; deleted messages cannot be restored.
4. Scenarios S1–S8 (REQ-017), plus the BL-018 and BL-019 checks (read-only via nats-box).
5. End state: flags on, migration 035 stays, stream at 7 days with TTL allowed; the overlay is copied to the main checkout only with separate approval.

**Backlog**: BL-019 in-progress → done. BL-016 stays blocked only on confirmation of this plan.

## REQ-022 – Human confirms the amended staging deploy plan (BL-016)
**Timestamp**: 2026-12-03T05:01:54Z
**Human** (answer to the confirmation question, which restated the plan: migration 035, the four flags, `bit deploy --all --loki --context staging`, the kill/stop/restart scenarios, and the stream changes: 7-day `max_age` deleting the oldest ~8–10k messages, `allow_msg_ttl` on for good): "Run the full plan (Recommended)".

**Interpretation**: REQ-017 blocker 1 is resolved for the plan in REQ-021. BL-016 starts. Staging writes are limited to that plan; anything outside it (for example copying the flag overlay to the main checkout) still needs separate approval.

**Backlog**: BL-016 blocked → in-progress.

## REQ-023 – BL-016 deploy (steps 1–3)
**Timestamp**: 2026-12-03T05:12:16Z
**Context**: LLM progress within REQ-022. Deploy from this worktree at `62948656`.

**Step 1, migration 035** (2026-12-03T05:02:43Z): `CREATE TABLE` ×2, `CREATE INDEX` ×3, exit 0. Both tables exist and are empty.

**Step 2, flags**: the four Sprint 71 flags (`true`) appended to the worktree's git-excluded `env/staging/tool-orchestrator.yaml`. After the deploy, tool-orchestrator's environment shows all six lifecycle flags `true` (flag names and values only).

**Step 3, deploy**:
- Attempt 1 (05:02:57Z) failed after 9 s, before any build or compose step: `.secure.staging/gcp-credentials.json` was missing in the worktree. The worktree's `.secure.staging/` held only the tracked `.gitignore`/`.gitkeep`. REQ-004 ("`.secure.staging` was already present") was wrong: only the directory was. Staging unchanged (all containers still up 32 h). A later failure would have been worse: without `.secure.staging/.env` the containers would have started with no secrets.
- Fix (local only): copied `.secure.staging/.env` and `gcp-credentials.json` from the main checkout (`cp -p`, verified identical with `cmp`, contents not read; both git-ignored).
- Attempt 2: `npm run brat -- bit deploy --all --loki --context staging`, 05:04:12Z–05:11:03Z, **19 succeeded, 0 failed**. All 26 containers up; `context-pack` was unhealthy before the deploy (BL-001), so it was not checked as part of this deploy.

**Stream (BL-018/BL-019)**, from `/jsz` and Loki:
- 05:10:50.381Z context-pack logged `nats.stream.max_age_updated` (`fromSeconds` 0 → `toSeconds` 604800). The other Bits logged `nats.stream.exists` with `maxAgeSeconds` 604800. No `ensure_failed`.
- At 05:11:15Z: `max_age` 604800 s; first sequence 8465 (first message 2026-11-26T05:11:22Z), so **8,464 messages older than 7 days were deleted** (estimate 8–10k); 150,301 messages, 194.7 MB; 97 consumers.
- 05:11:20.728Z context-pack logged `nats.stream.msg_ttl_enabled`; `allow_msg_ttl` true by 05:11:23Z. No `msg_ttl_unavailable` or `msg_ttl_lost`.

**After the deploy** (read-only psql, Loki):
- `bit_registry`: 18 Bits `active`, all with `lastHeartbeatAt` 05:11:20–05:11:33Z, `heartbeatIntervalMs` 30000, `health` healthy, `toolCount` equal to their registry rows.
- `platform_tool_registry`: 259 rows, all `active`; 0 with origin `tool-orchestrator`; newest `importedAt` 05:10:59Z (re-discovery on start, as in Sprint 70 deploys).
- llm-bot `list_tools.completed` from tool-orchestrator: `toolCount` 289 at 05:11:01Z, against the BL-001 baseline 288. The +1 is BL-012's `tool.metrics`, the only MCP tool this sprint registers (`git diff 53b1966d..HEAD`).

**S1** (healthy window) runs 05:11:30Z–05:21:30Z.

## REQ-024 – BL-016 scenarios S1–S8 on staging
**Timestamp**: 2026-12-03T05:32:15Z
**Context**: LLM progress within REQ-022. Evidence from read-only psql (`default_transaction_read_only=on`), Loki and nats-box. Tool executions went through tool-orchestrator `POST /v1/tools/:tool` from inside its container (`X-Model-ID: reflex`; an earlier call with an unknown model id was refused as `denied`).

| # | Result | Evidence |
|---|---|---|
| S1 healthy window 05:11:30–05:21:30Z | **Pass** | 360 `heartbeat_recorded`, exactly 20 per Bit for all 18 Bits (30 s). Handler `durationMs` p50 2, **p95 4**, p99 7, max 42. 0 `bit_degraded`, 0 promoted; 20 `heartbeat_ignored`, all `why=self` (tool-orchestrator). End: 18 Bits active, `lastHeartbeatAt` 05:21:20–05:21:33Z; 259 tools active. Heartbeat subject 190 msgs = 19 heartbeating Bits × 10 (BL-018). |
| S2 `docker kill` utility 05:21:53Z | **Pass** | Last heartbeat 05:21:27.223Z → `bit_degraded` 05:22:57.764Z (`silenceMs` 90498, `timeoutMs` 90000, `degradedTools` 25): 64 s after the kill, under 150 s. 25/25 utility tools `degraded`, `degradedBy=heartbeat.timeout`; `tool.updated.v1` 256 → 281 (+25); other 17 Bits and 234 tools active. |
| S3 execute degraded tool | **Pass** | `mcp:utility/bit.health`: `tool_gateway.execute.degraded` (warn) then MCP attempt "fetch failed" (500, 37 ms server side); metric row `outcome=error`, `toolStatus=degraded`, `errorType=network`. |
| S4 `docker start` utility 05:23:33Z | **Pass** | `started_received` 05:23:34.350Z, `restart_detected` (`restartCount` 10, previous instance `0baad903…`), `tools_recovered` 25; `tool.updated.v1` 281 → 306 (+25); 25/25 active, no `degradedBy` left. |
| S5 `docker stop` scheduler 05:23:53Z | **Pass** | `stopped` published 14 ms after SIGTERM; 16/16 tools `deprecated` (`deprecatedBy=bit.stopped`); `tool.deprecated.v1` 56 → 72 (+16). `mcp:list_schedules` while stopped: 503 in 49/4/4 ms client side (2 ms server side), LLM-readable "temporarily unavailable … stopped … available again when the service restarts", no MCP call. `docker start` 05:24:52Z: `restart_detected`, `tools_reactivated` 16, `tool.updated.v1` 306 → 322 (+16); the tool executes again (200). |
| S6 metrics | **Pass** | `mcp:counter.list`: 40 × `{}` (200) and 10 × invalid `scopeType` (500, input validation). 50 raw rows: 40 `success`, 10 `error`/`tool_error`, `toolStatus=active`. Aggregate (05:25:52Z) read through `tool.metrics`: `errorRate` 0.2, success 40, failure 10, p50/p95/p99 10/15/69 ms, breakdown 100 % `tool_error`. |
| S7 `docker restart` tool-orchestrator 05:27:19Z | **Pass** | `heartbeat_monitor.stopped` → `started` 05:27:30.924Z; 3 checks with `degraded: []`; 6 `heartbeat_ignored why=self`; `skipping_self` on 4 paths; 0 rows with origin `tool-orchestrator`; 259 tools and 18 Bits active; no tool events. The only row with a new `importedAt` is the composition `grockle` (re-registered by `registerCompositionTool()` on every start, Sprint 65 code, unchanged this sprint). |
| S8 chat | **Pass** | `staging-chat-check.js` (dev MCP `message_send` path; the bitbrat-dev MCP server was not connected this session): correlation `be72f588…`, ack after 8.7 s; llm-bot `llm_call.finish` "It is 05:31 UTC.", `llm_bot.processed` OK 05:31:31.970Z; api-gateway `egress.forwarded`. llm-bot tool count 289 = baseline 288 + `tool.metrics`. |

**Stream at 05:31:59Z** (`nats stream info BITBRAT`): Maximum Age 7d0h0m0s; Allows Per-Message TTL true; Required API Level 1; first sequence 8,985 @ 2026-11-26 05:32:07 (rolling); 150,100 msgs, 186 MiB; 597 interior deletions (expired heartbeats).

**Findings (pre-existing, not caused by Sprint 71)**:
1. **tool-orchestrator's own MCP tools receive no arguments.** In the `getMcpServer()` override, own tools are registered with their Zod `inputSchema`, so the SDK calls the callback as `(args, ctx)` (`createToolExecutor` in `@modelcontextprotocol/server`). The callback treats the first parameter as the context (Sprint 65 HOTFIX-007, written for the schema-less aggregated tools) and reads `args.mcpReq.params.arguments`, which is undefined, so every own tool runs with `{}` (`mcp_server.tool_handler_invoked hasArgs:false`). Effect here: `tool.metrics` `toolId`, `sortBy`, `limit` and `minExecutions` are ignored over MCP (the S6 read used the default top-N mode). Same for every other argument-taking tool-orchestrator tool.
   - **Correction (2026-12-03T05:38Z): aggregated tools, llm-bot's normal path, are affected too.** They are registered without a schema, so the SDK calls the callback with only `ctx`; the code reads `ctx.mcpReq.params.arguments`, but `@modelcontextprotocol/server` 2.0.0 builds `mcpReq` from `id`, `method`, `_meta` and internals only, with no `params`. Every aggregated call is forwarded with `{}`. Staging evidence: the only aggregated calls in 48 h were 5 × `mcp:generate_image` on 2026-12-01T21:07Z (Twitch), all logged `toolArgsKeys: []` and all failed at image-gen-mcp with "prompt: Invalid input: expected string, received undefined". Reproduced with the real SDK (in-memory transport) in a new test. The SDK's `fromJsonSchema()` gives a schema-carrying registration that receives `(args, ctx)`.
2. **`docker stop` always ends in SIGKILL after 10 s** (exit 137): `close()` runs (the `stopped` event goes out in ~14 ms) but nothing calls `process.exit()` and the HTTP server stays open. Same at `53b1966d`.
3. `registerCompositionTool()` rewrites `importedAt` for compositions on every orchestrator start, so `importedAt` is not an import signal for compositions (refines Sprint 70 LEARN-002).

## REQ-025 – Amendment: tool-orchestrator MCP tools must receive their arguments (BL-020)
**Timestamp**: 2026-12-03T14:32:22Z
**Human** (answer to the question that described the REQ-024 finding: no arguments reach tool-orchestrator's own MCP tools or the aggregated tools it relays for llm-bot): "Fix now + redeploy (Recommended)".

**Interpretation**: scope amendment (AGENTS.md §2.4.1), new backlog item BL-020: fix both registration paths, add tests that use the real MCP SDK, redeploy with `bit deploy --all --loki --context staging` (approved here; it restarts every container and makes no further stream changes), then verify on staging that `tool.metrics` honours `toolId` and that a chat-triggered tool call reaches its tool with arguments. BL-016 waits on BL-020 for that re-verification.

**Backlog**: BL-020 added (todo → in-progress). BL-016 in-progress → blocked (waits on BL-020; WIP limit 1).

## REQ-026 – BL-020 implemented, redeployed and verified; new finding (llm-bot sees no tool parameters)
**Timestamp**: 2026-12-03T14:43:19Z
**Context**: LLM progress within REQ-025. Fix commit `2dcff5b9`.

**Implementation** (`src/apps/tool-orchestrator-service.ts`):
- Registry tools (`getMcpServer()` aggregated loop and `getMcpServerForNamespaces()`) register with `REGISTRY_TOOL_INPUT_SCHEMA = fromJsonSchema({ type: 'object', properties: {} })` from `@modelcontextprotocol/server`, so the SDK calls `(args, ctx)`. The advertised schema is unchanged; the source Bit still validates.
- Own tools and `executeToolById()` read `(args, ctx)`.
- Test: `mcp-own-tool-arguments.test.ts`, 6 tests through the real SDK (in-memory transport); 4 fail on the old code (own-tool args and `_meta`, `tool.metrics` `toolId`, aggregated and namespace forwarding); 2 guards pass on both (schema rejection, advertised schema unchanged). tool-orchestrator suites 44 passed (533 tests); ESLint and build clean.

**Redeploy**: `npm run brat -- bit deploy --all --loki --context staging`, 14:35:02–14:39:59Z, **19 succeeded, 0 failed**. Afterwards: 18 Bits active and heartbeating, 259 tools active, 0 self rows, 0 `bit_degraded`; stream unchanged (`max_age` 604800 s, `allow_msg_ttl` true, first message 2026-11-26T14:42:54Z).

**Staging verification** (container logs; Loki was briefly behind after promtail restarted):
- Own tool: `tool.metrics` `{toolId: "mcp:counter.list"}` over MCP returns `mode: tool` with the aggregate (daily bucket 2026-12-03: 50 executions, `errorRate` 0.2). `{sortBy: p95LatencyMs, limit: 2, minExecutions: 0}` is honoured (before: all ignored).
- Relayed tool, direct MCP call to `utility.counter.list`: `raw_params` `toolArgsKeys` `["scopeType"]` and `["scopeType","includeExpired"]` (before: always `[]`). `scopeType: "bogus"` is rejected by utility's own validation ("expected one of global|stream|user|session|custom"), so the arguments reach the source Bit; `scopeType: "global"` succeeds.
- Chat (correlation `67465f34…`): llm-bot called `counter.list` through tool-orchestrator, `execute_mcp.success`, reply "The `counter.list` tool returned **0 counters** for the global scope", `llm_bot.processed` OK. But `toolArgsKeys` was `[]`: the model sent no arguments although asked to.

**New finding (pre-existing, outside BL-020)**: llm-bot shows the model no parameters for any tool served by tool-orchestrator. `prepareToolsForLlm` (`src/common/profiles/llm-profile.ts`) looks each tool's JSON Schema up in `platform_tool_registry` by an id mapped from the MCP name, e.g. `mcp:utility.counter.list`, but registry ids are `mcp:counter.list` / `mcp:scheduler/bit.health` (names changed in Sprint 68). All 293 lookups in this chat logged `schema_fallback` and none `schema_injected`, so the model gets the advertised empty-properties schema and sends `{}`. Fix options: map names back to registry ids in llm-bot, or have tool-orchestrator advertise each tool's stored schema. The second sends about 260 real schemas to the LLM, and an unsupported construct can make the provider reject the whole request (the Sprint 70 llm-bot outage was a tool-list problem), so it needs care.

**BL-020 acceptance**: met except the chat line. The relayed-path check was made by direct MCP calls, because the model sends no arguments until the finding above is fixed (recorded as a deviation).

**Backlog**: BL-020 in-progress → done.

## REQ-027 – Amendment: the LLM must see tool parameters (BL-021)
**Timestamp**: 2026-12-03T17:06:58Z
**Human** (answer to the question that described the REQ-026 finding and its risk: about 260 real schemas reach the LLM, and one rejected schema can fail every llm-bot request): "Fix now in Sprint 71".

**Interpretation**: scope amendment (AGENTS.md §2.4.1), new backlog item BL-021: make the LLM receive each tool's real parameter schema, check every schema it would receive before deploying, redeploy staging a third time (approved here), and verify with chat that an argument-taking tool gets its arguments. If llm-bot fails after the deploy, roll back at once (redeploy the previous commit) and report. BL-016 waits on BL-021.

**Backlog**: BL-021 added (todo → in-progress); BL-016 stays blocked, now also on BL-021.

## REQ-028 – BL-021 implemented, deployed and verified
**Timestamp**: 2026-12-03T17:18:36Z
**Context**: LLM progress within REQ-027. Commit `c6022872`.

**Design**: fix at the source. tool-orchestrator advertises each registry tool's stored schema in `tools/list` (`modules/registry/registry-tool-schema.ts`, `registryToolInputSchema()`, a Standard Schema with `~standard.jsonSchema` and a pass-through `validate`). llm-bot is unchanged: its bridge already wraps the MCP schema with the AI SDK `jsonSchema()` when its own registry lookup misses (always, since Sprint 68). Normalization: unwrap the stored AI SDK wrapper `{ jsonSchema }` (258 of 259 rows), drop the root `$schema`, require an object root (otherwise the empty schema). No validation at tool-orchestrator.

**Pre-deploy check of every schema the LLM would receive** (staging `platform_tool_registry`, read-only; normalization run on all 259 rows): 0 fallbacks; all roots `type: object`; no `$schema`, `$ref`/`$defs`, type lists, root combinators or arrays without `items`; 91 tools without parameters; 27 free-form maps (`additionalProperties: {}`) and 2 nested `anyOf`, both accepted by OpenAI non-strict function calling. llm-bot's tools are non-strict: `@ai-sdk/openai` 3.0.1 sends `strict` only when a tool sets it (`strictJsonSchema` applies to `response_format` only). Total about 42 KB (≈10k tokens); llm-bot sends all 293 tools per request (`filteredToolCount` 293).

**Tests**: `registry-tool-schema.test.ts` (15) and two real-SDK tests in `mcp-own-tool-arguments.test.ts` (stored schema in `tools/list`, fails on the BL-020 code; stale arguments still pass through). Related suites 47 passed (575 tests); ESLint clean. The new test caught a shared fallback object (fixed before commit).

**Deploy 3**: `bit deploy --all --loki --context staging` 17:11:38–17:16:37Z, **19 succeeded**.

**Staging verification**:
- Chat `cb40bf3d…` (same text as REQ-026's `67465f34…`): `tools_prepared` 293 with schema; llm-bot called `counter.list`; tool-orchestrator `raw_params` `toolArgsKeys` **`["scopeType","scopeValue","includeExpired"]`** (before: `[]`); `execute_mcp.success`; reply "The `counter.list` call returned **0 counters**."; `llm_bot.processed` OK. OpenAI accepted all 293 schemas; no rollback needed.
- Cost, `prompt_logs.usage`: the same request used 11,117 tokens before and **17,182** after (+6,065, +55 %).
- After the deploy: 0 `bit_degraded`; 18 Bits and 259 tools active; 0 self rows; stream unchanged (`max_age` 604800 s, `allow_msg_ttl` true); `tool.metrics` `toolId` still returns `mode: tool` and counts the LLM's call.

**Backlog**: BL-021 in-progress → done. BL-016 blocked → in-progress (verification report).

## REQ-029 – BL-016 done; BL-017 closeout and handoff
**Timestamp**: 2026-12-03T17:21:57Z
**Context**: LLM progress within REQ-003 (closeout per AGENTS.md §2.7–2.9.1).

- `verification-report.md`: 20 items done with evidence, BL-017 completed by the handoff; no partial, deferred or cancelled items; 8 deviations with dispositions; staging scenarios and end state.
- Final `NATS_VERIFY_URL=nats://localhost:14222 validate_deliverable.sh` (throwaway `nats:2.15.3-alpine`, stopped afterwards): **Passed 61, Failed 0, Warnings 0**; no working-tree residue.
- `retro.md` (OBS-001–009, PART-001–003, FOLLOW-001–010) and `key-learnings.md` (LEARN-001–008).
- `publication.yaml`: branch, PR policy (human creates the PR after the push, REQ-003), release decision with the human.
- Not done without separate approval: copying the Sprint 71 flag overlay (`env/staging/tool-orchestrator.yaml`) to the main checkout (FOLLOW-001).

**Backlog**: BL-016 in-progress → done; BL-017 todo → in-progress (done at the handoff push).
- The sprint MCP tool rejects `ready-for-handoff` (accepts planning, in-progress, validating, verifying, published, complete), so `sprint-manifest.yaml` was set to `ready-for-handoff` directly, as AGENTS.md defines it; the tool's index still shows the previous status.
- Handoff push: 2026-12-03T17:22:24Z, `origin/feature/sprint-71-ygjyxw-sprint-71-tool-lifecycle-relia` (new branch) at `0df1fb93`, exit 0. BL-017 in-progress → done. Completion waits for the human's declaration; the PR is the human's (REQ-003).

## REQ-030 – Human declares "Sprint complete"
**Timestamp**: 2026-12-03T17:34:26Z
**Human**: "Sprint complete. Please use the MCP tooling to complete the sprint and be sure to complete all required sprint artifacts. Then commit and push all changes."

**Interpretation**: completion declaration per AGENTS.md §2.9, `completionMode: normal`. Complete the sprint with the sprint MCP tool, finish the artifacts (manifest, backlog sprint status, verification report, publication record), commit, and push. Not included: copying the Sprint 71 flag overlay to the main checkout (no approval given; FOLLOW-001 stays open) and worktree cleanup (after the PR is merged, per §2.9).

**Actions**:
- `complete-sprint` (sprint MCP, `completionMode: normal`) at 2026-12-03T17:34:28.291Z: validated `verification-report.md`, `retro.md`, `key-learnings.md`; set `sprint-manifest.yaml` to `status: complete`, `completedAt`, `completionMode: normal`.
- The tool also wrote the Sprint 71 entry (status `complete`) to `planning/sprint-index.yaml` in the main checkout's working tree. That checkout is on an unrelated branch with other uncommitted changes (other sprints' manifests and index entries), so the index change is left uncommitted there as the tool's state; it is not part of this branch.
- Backlog `sprint.status: complete` (`completion_mode: normal`); verification report, README and publication record updated; committed and pushed to the sprint branch.
- Completion push: 2026-12-03T17:35:17Z, `0df1fb93..9f6ff81d`, exit 0; the following records-only commit is pushed as well.

## REQ-031 – Copy the staging overlay to the main checkout (FOLLOW-001)
**Timestamp**: 2026-12-03T17:37:44Z
**Human**: "Please copy the staging env to the main"

**Action**: compared first: the only difference between the main checkout's `env/staging/` and this worktree's was the four Sprint 71 flags in `tool-orchestrator.yaml`. Copied with `cp -Rp`; `diff -rq` now reports the directories identical. The main checkout's `env/staging/` is git-excluded (`.git/info/exclude`), so no tracked file changed. Deploys from `main` now keep `ENABLE_TOOL_HEARTBEAT_MONITOR`, `ENABLE_TOOL_STATUS_ENFORCEMENT`, `ENABLE_TOOL_LIFECYCLE_EVENTS` and `ENABLE_TOOL_EXECUTION_METRICS` on (with the Sprint 70 flags). FOLLOW-001 done.
