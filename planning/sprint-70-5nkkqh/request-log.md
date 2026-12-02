# Request Log – sprint-70-5nkkqh

## Request 1
**Timestamp**: 2026-11-30T18:28:25.584Z
**Prompt**: Start sprint
**Interpretation**: User initiated sprint via MCP start-sprint tool (unified worktree model)

**Details**:
- Title: Sprint 70: Event-Driven Tool Discovery Foundation
- Goal: Establish event-driven synchronization between Bits and tool-orchestrator with lifecycle events (bit.started.v1, bit.stopped.v1), eliminating dual-registration complexity. Includes circular import prevention and feature flags for gradual rollout.
- Owner: christophernavta

**Actions**:
- Created git worktree: .worktrees/sprint-70-5nkkqh/
- Created feature branch: feature/sprint-70-5nkkqh-sprint-70-event-driven-tool-di
- Created planning directory in worktree: .worktrees/sprint-70-5nkkqh/planning/sprint-70-5nkkqh/
- Created sprint-manifest.yaml in worktree

**Artifacts** (all in worktree, on feature branch):
- .worktrees/sprint-70-5nkkqh/planning/sprint-70-5nkkqh/sprint-manifest.yaml
- .worktrees/sprint-70-5nkkqh/planning/sprint-70-5nkkqh/request-log.md

**Note**: This sprint uses the unified worktree model where ALL sprint work (code + planning artifacts)
happens in the worktree. After PR merge, planning artifacts will be in main repo at planning/sprint-70-5nkkqh/

## Request 2 (REQ-002)
**Timestamp**: 2026-11-30T19:00:00Z
**Prompt**: Assume Lead Implementor role; familiarize with Sprint 69 technical-architecture.md and implementation-plan.md; create a Sprint Execution Plan and trackable prioritized YAML backlog for Sprint 70.
**Interpretation**: Planning phase (AGENTS.md §2.4). Produce execution-plan.md and backlog.yaml only; no code changes until human approval.

**Actions**:
- Read Sprint 69 TA, IP (Sprint 70 section), coherence-analysis, retro; AGENTS.md §2.3-2.5; execution-plan template and backlog example
- Verified TA assumptions against current code (read-only): base-server start/close/publishRegistration, events.ts topics, tool-orchestrator registration path, ToolRegistryDocument schema, McpClientManager, bridge tool IDs, postgres-store filters, feature-flag manifest, architecture.yaml defaults
- Baseline: `tsc --noEmit` clean; `jest src/apps/tool-orchestrator-service.test.ts src/common/__tests__` → 9/9 suites pass (28 passed, 2 skipped)

**Key findings (drive deviations D1-D8 in execution plan)**:
- Real ToolRegistryDocument uses top-level `status` and `sourceMetadata.mcpServer.name`; TA's `data.status`/`originServer` do not exist
- TA's `discoverAndRegisterTools()` does not exist; discovery runs via mcpServerStore → RegistryWatcher → McpClientManager
- No circular-import guard exists on the current mcp.registration.v1 path
- Orchestrator adapter lacks `unregisterTool` used by `disconnectServer` (latent TypeError)
- DocumentStore cannot filter nested fields
- Bits cannot self-detect restarts; propose orchestrator-side detection via instanceId

**Artifacts**:
- planning/sprint-70-5nkkqh/execution-plan.md
- planning/sprint-70-5nkkqh/backlog.yaml (BL-001…BL-011, all approval: pending)

**Outcome**: Awaiting human approval of execution plan, decisions D1-D8, and PR policy (§10).

## Request 3 (REQ-003)
**Timestamp**: 2026-11-30T19:30:00Z
**Prompt**: Asked for effort to add nested-param filtering to DocumentStore interface and implementations; then: "Let's include it."
**Interpretation**: Scope amendment during planning (AGENTS.md §2.4.1). Add nested-path query support as a new backlog item and revise D7.

**Analysis (read-only)**:
- Only real implementation is PostgresDocumentStore; Firestore (deprecated) is the raw client and supports dot paths natively; interface signature needs no change
- Affected code: postgres-store.ts buildWhereClause (:456), orderBy (:201), vector field (:174); field names currently interpolated without validation
- Latent bug found: user-repo.ts:353 searchUsers filters on 'profile.username' → always empty on Postgres
- Migration 024 defines typed columns but later migrations (031+) use generic data JSONB; live shape to be confirmed before adding index
- Estimate: 3-5 h

**Changes**:
- backlog.yaml: added BL-012 (P0, appended at end, no deps); BL-005/BL-006 now depend on BL-012 and use server-side nested-path queries; BL-008 follow-up list updated; estimate 25-40 h
- execution-plan.md: D7 revised; baseline, scope, deliverables, working order (BL-012 first), acceptance criterion 10, testing, risks updated

**Outcome**: Execution plan (D1-D8, D7 revised) and backlog still awaiting human approval; PR policy (§10) still undecided.

## Request 4 (REQ-004)
**Timestamp**: 2026-11-30T19:45:00Z
**Prompt**: "Approved, I will handle the PR and yes on 3"
**Interpretation**: Human approves execution-plan.md and backlog.yaml (including D1-D8 with D7 revised). PR policy: human creates the PR; LLM pushes the verified branch at handoff. Test Bits for agent-dev E2E confirmed: utility, reflex, scheduler.

**Changes**:
- execution-plan.md: status approved; §10 PR policy set (human-owned PR); §12 approval dependency satisfied
- backlog.yaml: all items approval pending -> approved; sprint status in-progress
- sprint-manifest.yaml: status planning -> in-progress (via update-sprint-status)

**Next**: Commit planning artifacts; begin BL-012 (DocumentStore nested-path queries) per execution-plan §6 working order.

## Request 5 (REQ-005)
**Timestamp**: 2026-11-30T22:30:00Z
**Prompt**: (Interrupted the agent-dev Postgres start) "There seem to be issues with the agent-dev environments. Use the staging environment if one is needed"
**Interpretation**: Stop using agent-dev. Use the `staging` context for any live-environment validation (BL-012 real-PostgreSQL checks, BL-010 E2E).

**BL-012 implementation (before interruption)**:
- Wrote `src/common/persistence/__tests__/nested-path-query.test.ts` first; ran against UNCHANGED code: 20 single-segment cases passed (baseline proof), 32 nested/validation cases failed as expected (also showed `x' OR '1'='1` reached SQL unvalidated)
- Implemented parseFieldPath/jsonTextExpr/jsonValueExpr in `postgres-store.ts`; JSDoc in `interfaces.ts`
- Results: persistence tests 76 passed; `tsc --noEmit` clean; eslint clean; full `npx jest`: 459 suites passed, 0 failed (4836 passed, 316 skipped, 42 todo)

**Agent-dev attempt and cleanup**:
- `agent_dev_provision(name: agent-dev-sprint-70-validation)` ignored the name and created `agent-dev-1796094283479-f4af7939` while reporting the requested name; start by either name failed
- Interrupted command created no Docker resources (verified: no containers/volumes/networks)
- Restored tracked `.brat/ephemeral-contexts.yaml`; removed generated (gitignored) compose file, `env/agent-dev-1796094283479-f4af7939/`, and empty `.env.brat`

**Staging verification (no persistent changes)**:
- Read-only sessions (`default_transaction_read_only=on`) via `docker -H <staging> exec bitbrat-staging-postgres-1 psql`
- `platform_tool_registry` live shape is generic (id text, data jsonb, created_at, updated_at); 626 rows; migration 024 is stale
- Store-generated nested SQL vs hand-written `->` chain: identical counts for all 20 origins; `EXECUTE gen_eq('utility')` → 25 rows; nested ORDER BY correct
- Single-segment `data->>'status'` still uses `idx_platform_tool_registry_status`
- Migration 033 dry run in BEGIN/ROLLBACK: index created and used by the planner (Bitmap Index Scan); 0 indexes after ROLLBACK
- Findings: 367/626 tools have origin `tool-orchestrator` (live self-import corruption); `bit_registry` table absent; DocumentStore does not auto-create tables

**Backlog/plan changes**:
- BL-012 → done (evidence recorded); acceptance revised agent-dev → staging
- BL-005 revised: add migration 034 to create `bit_registry`
- BL-010 revised: E2E on staging, deploy plan confirmed with human first; scenario 4 adjusted for 367 pre-existing self-import rows
- execution-plan.md: §2 findings, §8, §9, §12, §13 updated for staging
- Not done: migration 033 not applied to staging (applied during BL-010 after deploy-plan confirmation)

**Note**: Main repo working tree shows modified `planning/sprint-index.yaml` and several older sprint manifests. These come from the sprint-index tooling, not from sprint-70 work; left untouched.

### REQ-005 (continued): BL-001 + BL-002
**Timestamp**: 2026-11-30T23:00:00Z
- BL-012 committed: `cec9cf77`
- BL-001: lifecycle topic constants, interfaces, `isBitLifecycleEventV1` guard (`src/types/events.ts`); topic registry entries (`architecture.yaml`); payload JSON Schema; topic-catalog section. 13 contract tests.
- BL-002: manifest flags plus key constants; `env/local/global.yaml` defaults (false); architecture.yaml comments. 7 tests.
- **BL-002 acceptance revised (safety)**: the approved criterion said to add the flags to `architecture.yaml` env lists. Every listed key is required (`Bit.ensureRequiredEnv` exits(1) when missing in persistence, scheduler, query-analyzer, disposition-service). Verified on staging (container env names only) that undeclared overlay keys reach containers, so the flags are delivered via env overlays instead. Same intent, no crash risk. A test asserts the flags are not required keys.
- Validation: tsc clean; eslint clean; `brat config validate` valid; full jest 461 suites passed, 0 failed (4855 passed, 316 skipped, 42 todo)
- **Finding (pre-existing, not fixed)**: `tools/brat/src/dev-mcp/agent-dev-e2e.test.ts` provisions real agent-dev contexts against the real repo root and leaves residue (`.brat/ephemeral-contexts.yaml` entry, `env/agent-dev-*`, compose file). A full `npx jest` run created `agent-dev-1796095565920-c3a58ba7`. Residue removed (no Docker resources were created). Likely contributes to the agent-dev confusion reported this session.

## Request 6 (REQ-006)
**Timestamp**: 2026-11-30T23:10:00Z
**Prompt**: "You can reach it via ssh root@staging.bitbrat.lan"
**Interpretation**: Staging access method for live validation. Matches the `ssh://` Docker host already used for read-only checks.
**Actions**: Verified direct SSH (read-only: hostname, `/opt/bitbrat-staging` listing). Remote deploy dir is a synced copy, not a git checkout; env overlays are resolved locally at deploy time, so BL-010 flag values go in local `env/staging/`. Saved staging-validation guidance to agent memory. Started BL-003.
- BL-003 implemented in `src/common/base-server.ts` with 10 tests. Design additions beyond the plan, both for safety: `stopped` is only published when `started` was (so test fixtures and never-started Bits emit nothing), and publishes are bounded by `BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS` (default 3000) so a stalled bus cannot hang `close()`. Validation: tsc/eslint clean; full jest 462 suites passed, 0 failed. Agent-dev e2e test residue removed again (no Docker resources).
- Read-only staging finding for BL-004: `service_registry/tool-orchestrator` is persisted `active` (source internal.mcp.registration.v1), so RegistryWatcher reconnects tool-orchestrator to itself on every boot. The guard must also cover the watcher callback, not only `handleMcpRegistration`. A stale active `tool-gateway` record also exists (no container running); out of scope.
- BL-004: `isSelfImport` guard on `handleMcpRegistration` + RegistryWatcher (callbacks extracted to `handleRegistryServerActive/Inactive`, no behavior change). 6 tests. Full jest 463 suites passed, 0 failed.
- BL-005: `BitLifecycleCoordinator` (new module) + flag-gated `internal.bit.started.v1` subscription; migration 034 (`bit_registry`); optional `lifecycle` field on tool docs; test fixture `FakeDocumentStore` in `__fixtures__/` (added `**/__fixtures__/**` to tsconfig exclude). TypeScript caught a logic error in the first draft (server-record write was always forced, which would cause double reconnects on first boot); fixed before testing. Staging: 034 dry-run in BEGIN/ROLLBACK plus store upsert SQL, and the generated reactivation SQL executed (0 rows); no persistent changes. Full jest 464 suites passed, 0 failed.
- BL-006: `handleStopped` (only the current instance's ACTIVE tools deprecated; manual, disabled and other-Bit tools untouched; nothing deleted; server record set inactive) plus a flag-gated `stopped` subscription. Registry adapter extracted into `createToolRegistryAdapter()` (proved line-identical to HEAD apart from the added no-op `unregisterTool/Resource/Prompt`). A baseline test proves the legacy adapter made `disconnectServer` throw TypeError. Known limitation logged for Sprint 71: restart reactivation also restores tools a new Bit version may have removed. Full jest 464 suites passed, 0 failed.
- BL-007: added an end-to-end dual-path parity suite (8 tests, real components). **Parity gap found and fixed**: staging Bits use `MCP_AUTH_TOKEN` (verified read-only: env var names plus `service_registry` env keys), and a record created only from `bit.started` lacked the `Authorization` reference. Added an additive `mcpAuth: 'bearer'` field to the started event (same condition as `publishRegistration`, never the value), and the coordinator now writes the identical `Bearer ${MCP_AUTH_TOKEN}` reference. Confirmed no pre-existing test files were modified this sprint. Full jest 465 suites passed, 0 failed.
- BL-008 docs (guide section + sprint README) and BL-009 `validate_deliverable.sh` (27 passed, 0 failed, 1 warning for e2e-test residue). The Sprint 69 script's `((x++))` under `set -e` pattern was avoided.
- BL-010 preparation (read-only): found that `brat bit deploy --dry-run` still calls `strategy.execute()`. For remote contexts it rsyncs `.brat/hooks` and scp's secure files to the host; only compose operations and the hook executor honor dry-run. **Not safe as a staging preview.** Logged as a follow-up. Staging overlays: no `env/staging/tool-orchestrator.yaml` or `utility.yaml` exist. A staging deploy plan was prepared for human confirmation (BL-010 not started).

## Request 7 (REQ-007)
**Timestamp**: 2026-12-01T13:55:00Z
**Prompt**: "Move forward with testing and validating in staging, being sure to update the staging configs as needed. Don't worry about rolling back or turning flags off there."
**Interpretation**: Deploy plan approved (migrations, overlays, 4-service deploy, scenarios 1-5). Post-validation state is sprint code with both flags ON. The scenario 6 flags-off run on staging is waived; it stays covered by tests.
**Actions**:
- Baseline (read-only): 626 tools, all active; 367 have origin `tool-orchestrator`. 22 `service_registry` records, all active (incl. stale `tool-gateway`, manual `obs-mcp`/`Tavily`). No `bit_registry` table and no origin index.
- Applied migrations 033 and 034 to staging Postgres via psql (`ON_ERROR_STOP=1`). Verified: `bit_registry`, `idx_bit_registry_status`, `idx_platform_tool_registry_origin_server` present. Staging has no migration-tracking table, and `migrations/` is not part of the deploy sync, so these are applied manually.
- **Finding**: docker-compose deploys pool every `env/<ctx>/*.yaml` overlay into one `.env.brat` (`EnvironmentResolver.resolve` is called without a service, and every compose service uses `env_file: .env.brat`). Per-service overlay files are therefore not per-service on docker contexts. `ENABLE_BIT_LIFECYCLE_EVENTS: true` went into `env/staging/global.yaml` to reflect its real scope, and `ENABLE_LIFECYCLE_TOOL_DISCOVERY: true` into a new `env/staging/tool-orchestrator.yaml` (only tool-orchestrator reads it). Recreated containers get the flags; others pick them up on their next deploy.
- Deploy of tool-orchestrator (`bit deploy tool-orchestrator --context staging --no-deps`) failed in the staging pre-deploy hook (`pre-deploy-gcp-auth.sh`). It needs `gcloud auth print-access-token` locally, and the gcloud session requires interactive re-authentication. Failed before any build or compose operation; the container is unchanged. `bit deploy` has no hook-skip flag. BL-010 is blocked pending human re-auth.
- Note: the updated `env/staging/` overlays live in this worktree (git-excluded). Copy them to the main checkout's `env/staging/` so future deploys from main keep the flags.

## Request 8 (REQ-008)
**Timestamp**: 2026-12-01T14:05:00Z
**Prompt**: "gcloud auth complete, you can proceed." Then, after a deploy-path question (answered "Stop; no staging deploy", then superseded): "Please use npm run brat -- bit deploy --all --loki --context staging"
**Interpretation**: Deploy the sprint branch to all staging services using the supported bulk path, with Loki. This supersedes the 4-service `--no-deps` plan.
**Actions**:
- Hook now passes. `bit deploy tool-orchestrator --context staging --no-deps` then failed at the base-image build: the remote `docker compose` received the local absolute path of `.docker-compose.tool-orchestrator.temp.yaml`.
- **Finding (pre-existing brat bug, not fixed)**: single-service docker-compose deploys cannot target remote (ssh) hosts. (1) The temp compose file is written locally and neither synced nor path-mapped. (2) It contains only the target service, so `--profile build-only build bitbrat-base` has no such service. (3) The copied `build.context: ../..` resolves relative to the repo root, not `infrastructure/docker-compose/services/`. The bulk path is unaffected (it scp's `.docker-compose.merged.yaml` and passes the remote path). A partial fix to `orchestrator.ts` was drafted and reverted (it covered (1) only). Logged as a follow-up.
- Side effect of the failed attempt: `/opt/bitbrat-staging` was cleaned and re-synced with sprint-branch sources and the new pooled `.env.brat` (normal pre-build sync). No containers were rebuilt or recreated.
- Ran `npm run brat -- bit deploy --all --loki --context staging` from the sprint worktree as directed.
- First `bit deploy --all --loki --context staging` (14:38–14:47Z): 19 succeeded, 0 failed. Flags verified in container env (flag names/values only).
- Scenario 1: 17 `bit_registry` docs. **Defect**: api-gateway overrides `start()` without `super.start()`, so it published no lifecycle events. Fixed in `59d71221` with a protected `publishLifecycleStarted()` and a source-guard test (fails on the pre-fix code, passes after). BL-003 evidence updated (material revision, acceptance unchanged).
- Scenarios 2–5 passed (utility restart, scheduler stop/start, tool-orchestrator restart, parity vs baseline). Scenario 4 criterion corrected: the pre-existing HealthUpdater rewrites `lastUpdatedAt` on every tool at startup and every 5 min, so `importedAt` is the import signal.
- Pre-existing findings logged (not fixed): registration handler never acks (22 dedupe drops; one redundant write after orchestrator restart); Bits don't exit on SIGTERM (exit 137); resource discovery errors for scheduler/event-router.
- Second `--all --loki` deploy (14:57–15:01Z) with the fix: api-gateway publishes `started`; 18 `bit_registry` docs. Mass restart: 17 `restart_detected`, 3 `stopped` retained across orchestrator replacement; all tool sets deprecated then reactivated with matching counts; 626/626 active; parity and self-import checks hold.
- Validation: `validate_deliverable.sh` passed 27, failed 0, warnings 0. Full jest: 465 suites passed, 0 failed; 4911 tests passed (316 skipped, 42 todo). Agent-dev e2e residue removed again (`.brat/ephemeral-contexts.yaml` restored; `env/agent-dev-*`, `docker-compose.agent-dev-*`, `.env.brat` deleted; all gitignored).
- BL-010 → done. BL-011 closeout: verification-report.md, retro.md, key-learnings.md, publication.yaml; guide updated with staging operational notes.
- Staging end state (per REQ-007): sprint code on all Bits, both flags ON, migrations 033/034 applied. The flag overlays live in this worktree's git-excluded `env/staging/`; the human should copy them to the main checkout.
- Handoff: branch pushed to `origin` at `22f9cc25` (2026-12-01T15:05:54Z). `publication.yaml` records it. Manifest set to `published` via `update-sprint-status` (the tool's handoff status; AGENTS.md calls it `ready-for-handoff`, which the tool rejects). BL-011 → done. PR: human-owned (REQ-004). The sprint is not complete until the human says "Sprint complete".
- **Timestamp note**: backlog and request-log timestamps are approximate. REQ-007/REQ-008 stamps were corrected against git commit times. Earlier-session stamps (2026-11-30T19:00Z – 2026-12-01T02:00Z) are internally ordered but predate their commits (03:01–03:51Z); git commit times are authoritative.

## Request 9 (REQ-009)
**Timestamp**: 2026-12-01T15:28:46Z
**Prompt**: "Why are registration messages not acked? Can we fix that?"
**Interpretation**: Explain the root cause, then fix it on the sprint branch as a small amendment (Rule S4: execution-plan §15, BL-013). This reopens the handed-off sprint; status goes back to in-progress until it is re-pushed.
**Root cause**: `Bit.onMessage` defaults to `ack: 'explicit'` (`src/common/base-server.ts`), and the NATS driver auto-acks only in `'auto'` mode (`nats-driver.ts`). The Sprint 65 tool-orchestrator subscription passed no ack option and its handler ignored `ctx`. `onMessage` acks only on handler errors or dedupe drops, so a successful registration was never acked and JetStream redelivered it after 60 s. The driver's in-process dedupe (10 min TTL) dropped and acked the redelivery, which hid the problem until an orchestrator restart.
**Scan**: 26 `onMessage` subscriptions in `src/apps`/`src/common`; only 2 never ack, both on `internal.mcp.registration.v1` (tool-orchestrator, active; tool-gateway, inactive). context-pack's subscription to the same topic acks correctly.
- BL-013 implemented in `3836cf90`: `subscribeMcpRegistration()` with explicit ack in `finally`; tool-gateway fixed the same way; source guard `on-message-ack-guard.test.ts` flags exactly the two subscriptions before the fix. Validation 27/0/0; full jest 466 suites passed, 0 failed (4918 tests passed).
- Staging deploy 3 (`--all --loki`, 15:29–15:34Z, 19 succeeded). JetStream consumer `staging-internal-mcp-registration-v1-tool-orchestrator-durable`: 0 outstanding acks, 0 redelivered, ack ~10 µs after delivery. It has 1,204 lifetime deliveries vs 412 for context-pack's always-acking consumer on the same subject, consistent with past redeliveries. Ack-window test: utility registration at 15:34:53.9Z, orchestrator restarted 15:35:09Z; at 15:36:25Z the new process had no registration delivery or store for utility and 0 dedupe drops. Pre-fix, a redelivery would have re-stored it at about 15:35:54Z.
- **Defect found during that deploy (BL-005/BL-006 race)**: query-analyzer's `started` (new instance) and `stopped` (old instance) were both queued while tool-orchestrator was replaced, then delivered 1.5 ms apart on separate subscriptions and handled concurrently. Both read `bit_registry` before either wrote, so the stale-stop guard passed. Its 14 tools were deprecated, `bit_registry` was set to stopped and the server record to inactive while the Bit was running. Fixed by per-Bit serialization in `BitLifecycleCoordinator` (`runExclusive`); 3 new tests fail before the fix and pass after. Recorded on BL-006 (acceptance unchanged).
- Race fix committed as `82b8cba1`. Staging deploy 4 (`--all --loki`, 15:39–15:44Z, 19 succeeded) reproduced the interleaving for utility: `started` (new) arrived, then `stopped` (old) 1.25 s later while the start was running. The stop waited and was correctly ignored as stale. query-analyzer healed. End state: 626/626 tools active, 18/18 Bits active, 0 handler errors, registration consumer 0 outstanding / 0 redelivered.
- Validation at `82b8cba1`: 27/0/0; full jest 466 suites passed, 0 failed (4921 tests passed). Agent-dev residue (`.brat/ephemeral-contexts.yaml`) restored. BL-013 → done. Re-handoff push follows.
- Re-handoff: pushed `79b60e9be4629f38172d32e097a9ca09d927140e` at 2026-12-01T15:45:18Z; `publication.yaml` history updated; manifest set to `published` via `update-sprint-status`.

## Request 10 (REQ-010)
**Timestamp**: 2026-12-01T20:13:00Z
**Prompt**: "We built and deployed the current code to staging and are not getting a response from the llm-bot. Is that expected? Trace ID 66f16f5e-7ca4-4412-af30-3c2404080861 for an example." Follow-ups: "You can use the bibrat trace tool as well", then "Yes" (do the code fix and the cleanup), then "Filter + deprecate" (cleanup variant).
**Interpretation**: Diagnose the missing reply; then, as approved, fix it on the sprint branch as a small amendment (Rule S4: execution-plan §16, BL-014) and clean up the self-import rows on staging. This reopens the handed-off sprint; status goes back to in-progress until it is re-pushed.
**Diagnosis**: `fleet_trace` on the trace: ingress-egress → event-router → auth → reflex (no match) → query-analyzer (OK) → llm-bot `llm_bot.processor.error` (`Invalid 'tools[233].name': string too long ... 129`) → `routing.next.fallback_egress` → ingress-egress `integration-bit.egress-missing-text` (Twitch; nothing sent). Loki history: last llm-bot success 2026-11-30T02:51:10Z; every llm-bot request since 03:17Z (6 total) failed the same way, during the Sprint 68 namespacing deploys and about 11 h before the first Sprint 70 staging deploy. llm-bot got no traffic during the Sprint 70 validation window, so BL-010 never exercised a chat reply.
**Root cause**: tool-orchestrator caps exposed names at 128 (`namespaces.join('.') + canonicalName`, Sprint 68); `McpBridge.qualifyToolId` adds `mcp:` and llm-bot's `ToolRegistry.getToolName` sanitizes to `mcp_` with no length bound. All 9 over-length names are self-import rows. Also found: tool-orchestrator serves every registry row regardless of `status` (`queryTools({})`, no filter), so deprecation never hid a tool from clients; reported to the human before the cleanup, who chose "filter + deprecate".
- Code: `20867e81` (llm-bot name bound, 7 tests; 3 fail on the old code) and `a6046333` (tool-orchestrator serves only active tools, 4 tests; 3 fail on the old code). tsc and eslint clean; tool-orchestrator + llm-bot suites 48 passed (380 tests).
- Staging data (approved): one transaction at about 20:27Z created `platform_tool_registry_backup_s70_bl014` (367 rows) and set those 367 rows `deprecated` (`lifecycle.deprecatedBy = cleanup.self-import`); result 259 active, 367 deprecated. Checked first that no code path resets `status` on existing rows (import and re-discovery merge other fields; HealthUpdater merges `health`; lifecycle reactivation needs `deprecatedBy = bit.stopped`).
- Staging deploy 5 (`--all --loki`, 20:28–20:33Z, 19 succeeded) with `a6046333`: llm-bot connected at 20:33:07 while only 45 tools were active (other Bits between stop and restart, their tools lifecycle-deprecated) and kept 74 tools, because it lists tools only on connect. A live `@BitBrat` message (platform `api`) still got a reply. After a manual llm-bot restart: 278 tools sent, longest name 76, reply OK. A first message without `@BitBrat` went to the router DLQ: rule `contextualization-reaction-bot` needs the mention (routing config, not a fault).
- Narrowed the filter in `47c411ca`: tools deprecated by a Bit stop (`deprecatedBy = bit.stopped`) are served again; disabled and other deprecations stay hidden. 4 tests fail on both the no-filter and the active-only versions. Recorded as a defect in my own change; hiding stopped Bits' tools needs `tools/list_changed` (FOLLOW-010).
- Staging deploy 6 (`--all --loki`, 20:38–20:43Z, 19 succeeded): llm-bot connected mid-deploy and received all 288 tools without a restart. Live message `d69f0e5c3664b62bce85344c5a1632e5`: 292 tools sent, longest name 76, no self-import tools, reply delivered (`egress.forwarded` 1/0). Self-import rows still 367 deprecated; 259 active; 18/18 Bits active; 0 lifecycle handler errors.
- Validation at `47c411ca`: 27/0/0. Full jest at `60f1eefe` (comment-only follow-up): 468 suites passed, 0 failed (4932 tests passed). Agent-dev residue (`.env.brat`) removed. BL-014 → done. Re-handoff push follows.
- Re-handoff: pushed `3695d95ed7b1c2cec8599589fd97af1c1b93f85a` at 2026-12-01T20:46:48Z; `publication.yaml` history updated; manifest set to `published` via `update-sprint-status`.

## Request 11 (REQ-011)

**Timestamp**: 2026-12-02T02:05:00Z
**Prompt**: "Please delete the deprecated rows"
**Interpretation**: Delete the 367 self-import rows on staging that BL-014 deprecated (`lifecycle.deprecatedBy = cleanup.self-import`), keeping the backup table. Data-only change on staging; no code change, no redeploy. The stale `tool-gateway` service_registry record is not in scope.
- Pre-checks (read-only): the only deprecated rows were those 367 (all `cleanup.self-import`, all origin `tool-orchestrator`); 259 active. Backup `platform_tool_registry_backup_s70_bl014` holds 367 rows with all four columns (`id`, `data`, `created_at`, `updated_at`), and the live rows match it apart from the cleanup fields. No foreign keys or triggers on `platform_tool_registry`; no other row mentions a self-import id.
- Delete (one checked transaction, 2026-12-02T02:07Z): removed rows that are in the backup and are `deprecated` + `cleanup.self-import` + origin `tool-orchestrator`; aborts unless exactly 367 are removed. Result: 367 deleted; `platform_tool_registry` = 259 rows, all active, 0 self-import rows; backup still 367.
- After: tool-orchestrator's 60 s cache refresh at 02:08:06Z loaded 259 tools (was 626). Live `@BitBrat` message `46914fd333ae2f49065d7b6bea89e3aa` got an llm-bot reply. llm-bot's list is unchanged (the rows were already hidden by `servableTools`).
- Restore if needed: `INSERT INTO platform_tool_registry SELECT * FROM platform_tool_registry_backup_s70_bl014 ON CONFLICT (id) DO NOTHING;` (restores the original active rows; the BL-004 guard stops them being re-imported, but restored rows would be served again).

## Request 12 (REQ-012)

**Timestamp**: 2026-12-02T02:15:00Z
**Prompt**: "Copy over the settings to the main worktree now"
**Interpretation**: Copy the staging flag overlays from this worktree's git-excluded `env/staging/` to the main checkout, so deploys from `main` keep both flags on.
- Compared all `env/staging/*` files first: only `global.yaml` differed (main lacked the Sprint 70 `ENABLE_BIT_LIFECYCLE_EVENTS: true` block, nothing else), and `tool-orchestrator.yaml` (`ENABLE_LIFECYCLE_TOOL_DISCOVERY: true`) was missing in main.
- Copied both files; both are byte-identical to the worktree copies. `env/staging/` is git-excluded in main, so nothing to commit there.

## Request 13 (REQ-013)

**Timestamp**: 2026-12-02T05:25:00Z
**Prompt**: "Sprint complete. Please use the MCP tooling to complete the sprint, finishing all required documentation, and then commit and push all changes."
**Interpretation**: Human declares normal completion (AGENTS.md §2.9). Record it, set the sprint to `complete` with the sprint MCP tool, finish the records, and push the sprint branch. No PR (human-owned) and no release.
- `complete-sprint` (completionMode `normal`): validated verification-report, retro and key-learnings; manifest and sprint index set to `complete`, `completedAt` 2026-12-02T05:25:36.696Z.
- Records finished: backlog `sprint.status: complete`; verification-report, retro, README and publication record show the final state; REQ-012 and REQ-013 logged.
- Final state: all 14 backlog items done; validation 27/0/0 and full jest 468 suites / 4932 tests passing at the last code change; PR not yet created (owner: human); worktree to be removed after the PR merges.
