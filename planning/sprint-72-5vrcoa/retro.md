# Retrospective – sprint-72-5vrcoa

## Outcome Summary

**Goal**: import tools from external MCP servers through the platform's own entry path (api-gateway → event-router → tool-orchestrator). Every event published by Sprint 72 code is InternalEventV2, and api-gateway is hardened (plan rev. 2, D1–D19, approved REQ-008).

**Delivered**: 19 backlog items done, BL-010 cancelled by human direction (REQ-005/REQ-006), BL-018 (closeout) in progress:
- import contracts and three InternalEventV2 event types;
- a deny-by-default import policy (allowlist, platform hosts and addresses, no redirects, checks on every connect);
- a fixture MCP server;
- external-server support in the MCP client;
- api-gateway hardening (token-only permissions, gateway-stamped `ingress.principal`, correlated error frames);
- the `mcp-import-request` routing rule;
- the import handler with authorization and expiry;
- re-import and removal;
- a liveness probe;
- `brat tool import` and dev MCP `mcp.import`;
- the llm-bot tool refresh;
- tool lifecycle events v2;
- documentation and the Bit-author migration guide;
- a validation script.

**Validation**: the staging end-to-end run (BL-017) passed S1–S12 on staging, and S13 is covered by unit tests. It found five defects, all fixed.

**Completion state**: awaiting the human's completion declaration.

**Accepted exceptions**:
- a ~38-minute staging outage during deploy attempt 3 (REQ-027);
- staging runs `139b4ff6`; the two later fixes (S3, S10) are unit-tested only;
- the running tool-orchestrator keeps the test allowlist until the next deploy.

## Observations

### OBS-001 – The human redirected the entry path twice during planning, and both changes held up in production

- Type: worked
- Evidence: REQ-004, REQ-005, REQ-006; BL-019, BL-020; BL-017 S1, S3, S5, S6
- Observation: plan rev. 1 sent import requests over a direct NATS `BusClient` (D11, BL-010). The human asked why api-gateway could not carry them (REQ-004), and then proposed routing from ingress with event-router rules (REQ-005). The investigation found that the existing reply path (routing-slip egress to the requesting socket) needed no gateway change. On staging, import requests and replies used exactly that path (S1, S3), and anonymous and permission-less requests were denied (S5, S6).
- Interpretation: questioning an assumption in the plan ("clients cannot send these events") removed a new publish path and a new client, and exposed a pre-existing security problem.
- Impact: BL-010 cancelled; BL-019 and BL-020 added. The import feature has no entry point of its own to secure.

### OBS-002 – The investigation found a pre-existing permission escalation in api-gateway

- Type: surprise
- Evidence: REQ-004 (`api-gateway.ts:204-210`, `auth.ts:243, 284-293`), BL-019, S6
- Observation: `?userId=brat-dev-mcp:*` overrode the authenticated identity, and permissions were then derived from that id by prefix. With anonymous WebSockets enabled on local and staging, an unauthenticated client could obtain `event:inject`. Token permissions were fetched and discarded. On staging after hardening, an anonymous `brat-dev-mcp:x` connection is refused `event.inject.v2` with a correlated error frame (S6).
- Interpretation: the identity-trust problem existed before Sprint 72, and only the "where do requests enter" question surfaced it.
- Impact: D15 hardening shipped unflagged, by explicit human approval (REQ-008).

### OBS-003 – Seeded API tokens had never validated

- Type: surprise
- Evidence: REQ-016 (`postgres-seed-writer.ts:292`), BL-001 baseline
- Observation: the token stores read the owner from `uid || user_id`, but `brat seed` writes `userId`, which all four staging tokens use. Those tokens silently became `anonymous` (anonymous WebSockets on) or got 401 (off).
- Interpretation: two writers and one reader of the same document disagreed on a field name, and the anonymous fallback hid it.
- Impact: the read accepts `userId` in all three places (BL-019).

### OBS-004 – A batch of tool events would have been acked as duplicates

- Type: surprise
- Evidence: REQ-012, BL-021, `idempotency-middleware.ts` `resolveIdempotencyId`
- Observation: base-server keyed Redis idempotency on `{topic, correlationId}`. A v2 batch shares the cause's correlationId (one `bit.stopped` → N `tool.deprecated.v2`). Every consumer, llm-bot first, would have dropped events 2..N. An explicit `idempotencyKey` attribute (the event's `eventId`) now wins.
- Interpretation: correlationId identifies a cause, not a message. Idempotency keyed on it breaks fan-out.
- Impact: found before any consumer shipped. On staging, llm-bot refreshed correctly on batches (S9, S10).

### OBS-005 – PostgreSQL JSONB key order made every reconnect look like a schema change

- Type: failure
- Evidence: REQ-028 (defect 2), `139b4ff6`, `external-tool-rows.ts`; BL-017 S1, S8, S10
- Observation: `upsertExternalToolRow` compared the stored `inputSchema` with `JSON.stringify`. JSONB returns keys shorter-first (`type, required, properties`), so every schema with `required` compared as changed. On staging, every connect published `tool.updated.v2`, overwrote the import provenance and triggered an llm-bot refresh. The BL-006 adapter test asserted "no events on an unchanged reconnect" and passed, because the fake document store preserves insertion order.
- Interpretation: a test double that is more faithful than the real store, on a property the code depends on, hides the defect.
- Impact: fixed with a key-order-insensitive comparison. Verified live: no events after a full restart (S8), and `UNCHANGED` on re-import (S10).

### OBS-006 – The staging run found five defects that unit tests missed

- Type: worked
- Evidence: `verification-report.md` "Defects found by the staging E2E"; REQ-028, REQ-029
- Observation: the five defects:
  1. a CLI crash on an unreachable gateway;
  2. the JSONB key-order churn (OBS-005);
  3. a redundant watcher restart of a fresh connection (the connect config lacked `status`);
  4. `[object Object]` in dev MCP logs;
  5. a removed tool listed twice in the re-import outcome.

  Defects 2 and 3 only appear with real PostgreSQL and the real registry watcher running together.
- Interpretation: the confirmed end-to-end plan paid for itself. Defects 2 and 3 would have produced continuous event churn in production.
- Impact: all five fixed with tests; defects 2 and 3 verified live after a redeploy.

### OBS-007 – An SSH multiplexing workaround caused a ~38-minute staging outage

- Type: failure
- Evidence: REQ-027 (attempts 1–4)
- Observation: SSH connects from the workstation failed intermittently. The LLM added a ControlMaster-multiplexed `ssh` wrapper. Deploy attempt 3 stopped every staging container, then hung on a dead multiplexed master until the 40-minute background limit. Attempt 4 used a non-multiplexed wrapper with retries and keepalives and succeeded at once. The REQ-029 redeploy used the same wrapper plus a 120-second stall watchdog and succeeded.
- Interpretation: a workaround that changes connection behaviour under a long, state-changing command needs a stall alarm, not just a timeout.
- Impact: staging was down from about 16:41–16:45Z to 17:20:47Z, disclosed in REQ-027.

### OBS-008 – The workstation's node could not reach the staging LAN

- Type: friction
- Evidence: REQ-028
- Observation: `node` on the workstation got `EHOSTUNREACH` for LAN hosts while `/usr/bin/curl` and `/usr/bin/ssh` worked (probably macOS Local Network privacy). The staging sshd prohibits port forwarding. The E2E client therefore ran in a throwaway container on `bitbrat-staging-network`, with the branch's compiled `dist` mounted read-only and tokens in a 0600 env file. That is the real CLI and helper code, not a re-implementation.
- Interpretation: a reusable in-network runner removes the dependency on workstation networking for staging E2E.
- Impact: about 20 minutes of setup; it also found defect 1 (the CLI crash on an unreachable gateway).

### OBS-009 – brat's single-service deploy does not work for remote contexts

- Type: friction
- Evidence: REQ-029, `docker-compose-strategy.ts:402-475`
- Observation: `bit deploy tool-orchestrator --context staging` writes a minimal compose file locally and hands its local path to the remote compose. Only the bulk path transfers its file. The REQ-029 redeploy had to use `--all`, which stops every container one by one (most hit the 10 s grace, exit 137) for about 4 minutes.
- Interpretation: every staging fix costs a full-platform restart until the single-service path works.
- Impact: the S3 and S10 fixes were not redeployed (unit-tested only).

### OBS-010 – Token permission changes take up to 5 minutes

- Type: friction
- Evidence: REQ-029 (S5)
- Observation: api-gateway caches a validated token's owner and permissions for 5 minutes from first use (documented in `documentation/services/api-gateway.md`). The first S5 attempt ran inside the window and still carried `mcp:import`.
- Interpretation: tests that change token permissions must wait out the cache (or use a fresh token).
- Impact: one wasted S5 run; the scenario order was rearranged so token-free scenarios filled each wait.

### OBS-011 – A test failure was dismissed as environmental and excluded

- Type: process gap
- Evidence: REQ-023, REQ-025, REQ-030, REQ-032
- Observation: `agent-dev-e2e` failed in `docker compose down` throughout the sprint. It was labelled environmental and excluded from `validate_deliverable.sh` without reading the compose error. The error named the cause: `llm-bot` depended on the inactive `tool-gateway` (a hard-coded rule in `parse-dependencies.ts`, stale since Sprint 66). The human caught it after completion.
- Interpretation: "environmental" needs evidence (the actual error line), and exclusions hide regressions as well as noise.
- Impact: a pre-existing brat defect shipped unreported in the sprint's validation; fixed after completion (REQ-032).

## Partnership Review

### PART-001 – Entry path and event model redirected by the human

- Human contribution: challenged plan rev. 1's "clients cannot send these events" (REQ-004), proposed event-router rules (REQ-005), and directed gateway hardening and InternalEventV2 for every published event (REQ-006).
- LLM contribution: read-only investigations with file and line evidence, which found the permission escalation and the reply path; then plan rev. 2 (D15–D19) and the backlog revision.
- Handoff quality: effective
- Improvement: when a plan adds a new transport or publish path, the LLM should first ask whether an existing entry point can carry it, before the human has to.

### PART-002 – Scope and policy decisions in one turn

- Human contribution: accepted the P1/P2 recommendations, the deprecation timeline, the PR policy ("I always create PRs") and staging as the test target (REQ-008).
- LLM contribution: one overview of the open decisions (REQ-007), and an approval question that named the three choices not yet confirmed directly.
- Handoff quality: effective
- Improvement: none needed; keep listing each decision's effect in the approval question.

### PART-003 – Staging plan confirmed once, then executed with an outage

- Human contribution: confirmed the full staging plan and the end state (REQ-026).
- LLM contribution: executed the plan, disclosed the outage with its cause and timeline (REQ-027), re-ran the approved deploy for the fixes under a watchdog (REQ-029), and returned staging to its baseline.
- Handoff quality: mixed
- Improvement: the outage came from an unreviewed change to how the LLM reached staging (SSH multiplexing), not from the confirmed plan. Changes to the deploy transport should be tested on a read-only command and run under a stall alarm before any state-changing deploy.

## Follow-up Candidates

### FOLLOW-001 – Make brat's single-service remote deploy work

- Rationale: fixes reach staging only through `--all` (OBS-009).
- Suggested owner: partnership
- Priority: high
- Related evidence: REQ-029, `tools/brat/src/orchestration/deployment/docker-compose-strategy.ts:402-475`

### FOLLOW-002 – Graceful shutdown within the docker stop grace period

- Rationale: most services exit 137 on `docker stop`, so a full redeploy takes about 4 minutes of sequential stops, and Bits may not publish `bit.stopped` cleanly.
- Suggested owner: partnership
- Priority: medium
- Related evidence: REQ-029 deploy log (exit 137 for most containers)

### FOLLOW-003 – Make the fake document store reorder keys like JSONB

- Rationale: OBS-005. A test double that preserves key order hides comparisons that real PostgreSQL breaks.
- Suggested owner: llm
- Priority: medium
- Related evidence: `src/apps/tool-orchestrator-service/modules/lifecycle/__fixtures__/fake-document-store.ts`, `139b4ff6`

### FOLLOW-004 – Stop tool-orchestrator's 15-second reconnect loop to obs-mcp and tool-gateway

- Rationale: 15–16 connects in 4 minutes on staging; log noise and wasted connections.
- Suggested owner: partnership
- Priority: low
- Related evidence: REQ-029 S9 logs

### FOLLOW-005 – Fix pino-style logger calls in ToolRegistry and the health updater

- Rationale: entries are serialized as character maps (`{"0":"t","1":"o",…}`), which makes them unsearchable.
- Suggested owner: llm
- Priority: low
- Related evidence: staging tool-orchestrator logs (REQ-028, REQ-029)

### FOLLOW-006 – Reuse the in-network E2E runner

- Rationale: OBS-008. `planning/sprint-72-5vrcoa/staging-e2e.js` plus a throwaway container on the staging network ran the real client code without workstation networking. A maintained version (for example under `tools/`) would serve later sprints.
- Suggested owner: partnership
- Priority: low
- Related evidence: REQ-028, `planning/sprint-72-5vrcoa/staging-e2e.js`

### FOLLOW-007 – Deploy the closeout head to staging at a convenient time

- Rationale: staging runs `139b4ff6`; the two later fixes and the empty allowlist take effect on the next deploy.
- Suggested owner: human
- Priority: low
- Related evidence: REQ-029, `verification-report.md` S12

### FOLLOW-008 – Start Phase 3 of the internal.mcp.registration.v1 deprecation

- Rationale: the timeline was decided in REQ-008. Removal is no earlier than 90 days after this sprint merges, and the date is set when Phase 3 starts.
- Suggested owner: human
- Priority: low
- Related evidence: REQ-008, `documentation/guides/tool-lifecycle-migration.md` §7

### FOLLOW-009 – Check docker-compose.local.yaml for stale tool-gateway dependencies

- Rationale: `parse-dependencies.ts` now drops dependencies on inactive services; `infrastructure/docker-compose/docker-compose.local.yaml` still lists `tool-gateway` dependencies for some services and should be checked the same way.
- Suggested owner: LLM (next brat sprint)
- Priority: low
- Related evidence: REQ-032, `tools/brat/src/context/parse-dependencies.ts`
