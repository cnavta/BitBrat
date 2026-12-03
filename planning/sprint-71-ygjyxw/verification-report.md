# Deliverable Verification – sprint-71-ygjyxw

**Result**: All 21 backlog items done with evidence. Four scope amendments were directed by the human during the sprint (BL-018 to BL-021). The sprint branch is deployed on staging with all Sprint 71 flags on; scenarios S1–S8 pass, plus the stream retention checks and the re-verification of the two MCP fixes after redeploys 2 and 3.
**Completion**: the human declared "Sprint complete" on 2026-12-03; status `complete`, `completionMode: normal`, completed 2026-12-03T17:34:28Z via the sprint MCP `complete-sprint` tool (REQ-030).
**Branch**: `feature/sprint-71-ygjyxw-sprint-71-tool-lifecycle-relia` · **Validation**: `planning/sprint-71-ygjyxw/validate_deliverable.sh` (see Validation) · **Request log**: REQ-001 to REQ-028

## Completed

- [x] **BL-001** Staging read-only baseline (REQ-004): 259 active tools, 0 self-import rows, 18 `bit_registry` docs, no migration 035 tables, unbounded `BITBRAT` stream, llm-bot tool count 288.
- [x] **BL-002** Event contracts (`3dd9596a`): heartbeat fields, `internal.tool.{registered,updated,deprecated,removed}.v1`, guards, JSON schemas, topic catalog; 49 contract tests.
- [x] **BL-003** Four feature flags (default `false`) and validated numeric settings (`3dd9596a`); architecture.yaml source guard.
- [x] **BL-004** `degraded` status, status policy and serving rule (`138c4275`).
- [x] **BL-005** Bit heartbeat publishing in the base class (`81b5d96e`); 19 tests. Staging S1: 18 Bits × 20 heartbeats in 10 min.
- [x] **BL-006** Heartbeat handler with one write per beat, recovery (`918ad732`). Staging S1: handler p95 4 ms (target < 100 ms); S4 recovery.
- [x] **BL-007** Heartbeat timeout monitor (`960a88ef`). Staging S2: `docker kill` utility → degraded 64 s later (silence 90.5 s vs timeout 90 s), 25/25 tools `degradedBy=heartbeat.timeout`; 0 false positives in S1 and after each deploy.
- [x] **BL-008** Execution status gate, `ToolUnavailableError`, REST 503 (`d78c24e1`). Staging S3 (degraded: warn + attempt + metric `toolStatus=degraded`), S5 (stopped: 503, 2 ms server side, no MCP call, readable text).
- [x] **BL-009** Tool lifecycle events (`16dec761`). Staging: +25 `tool.updated` (S2), +25 (S4), +16 `tool.deprecated` (S5), +16 `tool.updated` (S5 restart); none on orchestrator restart (S7).
- [x] **BL-010** Metrics tracker, error categorizer, migration 035 (`b7594fcc`). Migration applied on staging 2026-12-03T05:02:43Z (REQ-023).
- [x] **BL-011** One metric per `execute` outcome (`d5b9fa46`). Staging S6: 50 raw rows (40 success, 10 `tool_error`).
- [x] **BL-012** `tool.metrics` read tool (`7baed2d2`). Staging S6: `errorRate` 0.2, p50/p95/p99 10/15/69 ms; `toolId` mode reachable over MCP after BL-020 (REQ-026).
- [x] **BL-013** Heartbeat-driven self-healing (`d7a4d53c`); 10 tests. Not exercised on staging (no lost `started` occurred); 0 `heartbeat_promoted` in S1 as expected.
- [x] **BL-014** Documentation (`0581c789`, updated with each amendment): tool-orchestrator guide, topic catalog, NATS architecture, environment-variables reference, sprint README.
- [x] **BL-015** `validate_deliverable.sh` (`0581c789`, extended for BL-018 to BL-021).
- [x] **BL-016** Staging end-to-end (REQ-022 to REQ-028): migration 035, four flags, three `bit deploy --all --loki --context staging` runs (19/19 each); S1–S8 pass (REQ-024); stream checks; BL-020/BL-021 re-verified.
- [x] **BL-018** Heartbeat message expiry, per-message TTL (`2f419729`). Staging: `allow_msg_ttl` on (logged once), heartbeat subject steady at 19 Bits × 10 messages.
- [x] **BL-019** 7-day stream retention, `max_age` (`405673ba`). Staging: `max_age` 0 → 7 days at 05:10:50Z (one Bit), 8,464 older messages deleted, window rolling (`Maximum Age: 7d0h0m0s`).
- [x] **BL-020** tool-orchestrator MCP tools receive their arguments (`2dcff5b9`). Staging: `tool.metrics` honours `toolId`/ranking arguments; relayed `utility.counter.list` arguments reach utility's validation.
- [x] **BL-021** The LLM sees tool parameters (`c6022872`). Staging: the LLM now sends `scopeType, scopeValue, includeExpired` to `counter.list` (before: `{}`); OpenAI accepted all 293 schemas.
- [x] **BL-017** Closeout: this report, `retro.md`, `key-learnings.md`, `publication.yaml`; handoff push `0df1fb93` (2026-12-03T17:22:24Z), completion push recorded in `publication.yaml`.

## Partial

- None. BL-013's self-healing path is unit-tested but did not trigger on staging, because no `started` event was lost during the sprint (not a gap in acceptance).

## Deferred or Cancelled

- None.

## Deviations

| # | Deviation | Disposition |
|---|---|---|
| 1 | Four scope amendments: BL-018 heartbeat expiry (REQ-018), BL-019 7-day stream retention (REQ-020), BL-020 MCP arguments (REQ-025), BL-021 tool parameters for the LLM (REQ-027). | Each directed by the human; execution plan rows 17–20 and README amendment tables. |
| 2 | Three staging deploys instead of one; the first attempt of the first deploy failed before any staging change (worktree lacked `.secure.staging/.env` and `gcp-credentials.json`; copied from the main checkout, contents not read). | Deploys 2 and 3 approved with BL-020/BL-021 (REQ-025, REQ-027). |
| 3 | Staging stream changes are permanent: `allow_msg_ttl` cannot be turned off; the 8,464 messages older than 7 days were deleted. | Confirmed by the human before the deploy (REQ-021, REQ-022). |
| 4 | Scenario S8's tool-count criterion: 289 vs baseline 288. | The +1 is BL-012's `tool.metrics`, the only MCP tool this sprint registers (REQ-023). |
| 5 | S8 and the BL-020/BL-021 chats used `staging-chat-check.js` instead of the dev MCP `message_send`. | The bitbrat-dev MCP server was not connected this session; the script uses the same client and `api` preset. |
| 6 | BL-020 acceptance line "a chat-triggered call carries arguments" was met only after BL-021; BL-020 was verified with direct MCP calls. | Recorded in REQ-026; met by BL-021 (REQ-028). |
| 7 | BL-020 registered registry tools with an empty permissive schema; BL-021 replaced it with the stored schema (still no validation at tool-orchestrator). | Intentional; the arguments path is unchanged. |
| 8 | LLM token cost: the same request used 11,117 tokens before BL-021 and 17,182 after (+55 %), because llm-bot sends all ~293 tools with schemas. | Inherent in BL-021; recorded as follow-up (retro FOLLOW-002). |

## Validation

- `NATS_VERIFY_URL=nats://localhost:14222 planning/sprint-71-ygjyxw/validate_deliverable.sh` (final, at the closeout head): **Passed 61, Failed 0, Warnings 0** (2026-12-03, at `368aa561` plus the closeout documents): artifacts, contract and amendment checks, build, `brat config validate`, ESLint, targeted suites, the real-server NATS check and the full `npx jest`; `git status` showed no residue.
- Earlier runs: 52/0/1 (BL-018), 56/0/0 (BL-019); one targeted-step failure on 2026-12-03 was the unrelated timing benchmark `performance.test.ts` (passed 5/5 standalone and in the same full run).
- Real NATS servers (`verify-nats-message-ttl.js`): 2.15.3 13/13, 2.10.29 10/10 (BL-018/BL-019).

## Staging End-to-End (BL-016)

**Setup** (REQ-023): migration 035 (05:02:43Z); `ENABLE_TOOL_HEARTBEAT_MONITOR`, `ENABLE_TOOL_STATUS_ENFORCEMENT`, `ENABLE_TOOL_LIFECYCLE_EVENTS`, `ENABLE_TOOL_EXECUTION_METRICS` = `true` in the worktree's `env/staging/tool-orchestrator.yaml` (with the Sprint 70 flags already on). Deploys: 05:04–05:11Z at `62948656`, 14:35–14:39Z at `2dcff5b9`, 17:11–17:16Z at `c6022872`; 19 succeeded each.

| # | Scenario | Result | Evidence |
|---|---|---|---|
| S1 | Healthy window 10 min | Pass | 360 `heartbeat_recorded` (20 per Bit, 18 Bits); p95 4 ms; 0 degraded; 20 ignored = own heartbeats |
| S2 | `docker kill` utility | Pass | degraded 64 s after the kill; 25/25 tools; +25 `tool.updated`; others unaffected |
| S3 | Execute a degraded tool | Pass | warn, attempt ("fetch failed"), metric `error`/`degraded`/`network` |
| S4 | `docker start` utility | Pass | `restart_detected`, `tools_recovered` 25, +25 `tool.updated` |
| S5 | `docker stop` scheduler, execute, start | Pass | 16 deprecated, +16 `tool.deprecated`; 503 in 2 ms, no MCP call; reactivated +16 |
| S6 | 40 success / 10 failure | Pass | 50 rows; `errorRate` 0.2 via `tool.metrics` |
| S7 | Restart tool-orchestrator | Pass | monitor restarts, 0 degraded, self heartbeats skipped, 0 self rows, no tool events |
| S8 | Chat round trip | Pass | replies OK on all three deploys; tool count 289 = 288 + `tool.metrics` |
| S9 | Flags off | Unit tests | as planned |
| — | Stream (BL-018/BL-019) | Pass | `Maximum Age 7d0h0m0s`, `Allows Per-Message TTL true`, heartbeats ≈ 190 |
| — | MCP arguments (BL-020) | Pass | `toolId` honoured; relayed args reach utility |
| — | LLM parameters (BL-021) | Pass | the LLM sends `scopeType, scopeValue, includeExpired` |

**End state on staging**: Sprint 71 code at `c6022872`; six lifecycle flags on; migration 035 tables present; `BITBRAT` stream with `max_age` 7 days and `allow_msg_ttl` on. The flag overlay exists only in this worktree's git-excluded `env/staging/`; copying it to the main checkout needs separate human approval (as in Sprint 70), otherwise a deploy from `main` turns the four Sprint 71 flags off again.

**Pre-existing findings recorded** (REQ-024, REQ-026): `docker stop` always ends in SIGKILL after 10 s (`close()` never exits the process); compositions get a new `importedAt` on every orchestrator start; llm-bot's own schema lookup never matches (now harmless, still logs 293 debug lines per request).

## Backlog Reconciliation

- `done` (21): BL-001 to BL-021; each has acceptance evidence in `backlog.yaml`.
- `blocked`, `deferred`, `cancelled`: none.
- No difference between backlog and implementation remains open.
