# Retrospective – sprint-74-825vr9

## Outcome Summary

Goal: handle the top-priority follow-up items and bugs found in Sprints 71–73 and not yet remediated.

Delivered in code, with tests that fail on the base code: Bits exit after `close()` (BL-003), single-service deploy on remote contexts (BL-004), a dev MCP server that connects in fresh worktrees (BL-005), a side-effect-free `--dry-run` (BL-006), a test document store in JSONB key order (BL-007), message-first logger calls with a typed guard (BL-008), no per-request registry lookup in llm-bot (BL-009), argument keys and correlationId on the namespace path (BL-010), a maintained staging tool-argument check (BL-011), warn-only tool-count warnings (BL-012) and agent-dev tests that leave the repository alone (BL-013). The four files in which the branch base was older than `origin/main` were restored (BL-020).

Completion state: complete, declared by the human on 2026-12-09 (REQ-006, `completionMode: normal`). Local validation passes (`validate_deliverable.sh`; full Jest twice with no failure). Staging validation (BL-018) passes for S1 to S8, with one recorded gap: the `--all` deploy was run by the human after a `gcloud` sign-in, so its own output and stop-phase duration are not on record. A fourth single-service deploy defect was found on staging and fixed during validation. BL-014, BL-015 and BL-016 were deferred by the human (D9).

## Observations

### OBS-001 – The sprint branch started from a commit older than main in four files

- Type: surprise
- Evidence: execution-plan §2.1, REQ-003 (D1), REQ-004 (D10), BL-001, BL-020
- Observation: the branch point `0e1694a4` contains `origin/main` but carried an older `architecture.yaml` (no `tool-orchestrator`, a staging host that no longer resolves), `package.json`, `package-lock.json` and `CHANGELOG.md`. Two suites failed on the base for that reason. The files were restored in one commit after the human's decision.
- Interpretation: comparing the branch point with `origin/main` at sprint start costs one `git diff --stat` and decides whether the baseline is trustworthy.
- Impact: two questions to the human; the staging deploy had to wait for the restore; the validation script changed twice.

### OBS-002 – Every fix was shown to fail on the base code

- Type: worked
- Evidence: BL-003 to BL-013 evidence lines ("n of m fail on the committed code")
- Observation: each new test was run against the pre-change code, or a mutation of the new code, before the item was closed. One mutation did not compile and was redone.
- Interpretation: the check is cheap when the backup and the byte-for-byte restore are scripted.
- Impact: no test in this sprint passes without the behaviour it names.

### OBS-003 – A commit claimed a check that had failed

- Type: failure
- Evidence: commit `bb7c71d6`, repaired in `a33ea5c4`; request-log "Slip (REQ-003)"
- Observation: an evidence string with `\.` in double quotes made `backlog.yaml` invalid. The parse check failed, which skipped the log entry chained to it, but the commit command ran anyway with a message saying the file parses.
- Interpretation: a commit that follows a check has to be chained to that check's success; the message has to be written from the check's output, not ahead of it.
- Impact: one unpushed commit carries a broken file and a false statement; both are recorded.

### OBS-004 – The log field existed but could not be tied to a request

- Type: friction
- Evidence: BL-010, BL-011 deviation, staging log read 2026-12-08
- Observation: the namespace execution event had no `correlationId`; only `mcp_operation.started` carried it. A field that proves which arguments arrived was not queryable for one chat.
- Interpretation: evidence fields need the request id on the same line.
- Impact: BL-011 grew by one code change and one real-SDK test.

### OBS-005 – Real sockets found a defect that mocks had hidden

- Type: surprise
- Evidence: BL-011 deviation, `api-gateway-client.connect-failure.test.ts`
- Observation: `ApiGatewayClient` re-emitted the WebSocket error with no listener attached, which ended the process and left `connect()` pending. A test against a closed real port hung until the cause was found.
- Interpretation: a client's failure path needs one test on a real socket.
- Impact: every dev MCP tool that connects to an unreachable gateway now reports an error and keeps the server alive.

### OBS-006 – Tests wrote into the repository and one could destroy contexts

- Type: surprise
- Evidence: BL-013; `agent-dev.test.ts`, `agent-dev-e2e.test.ts`, `base-server-yaml.test.ts`
- Observation: a provision test called the real handler (context entry, 21 overlay files, a compose file, `.env.brat`); the e2e suite's cleanup destroyed every agent-dev context in the repository; another suite rewrote `architecture.yaml` after each run.
- Interpretation: three sprints had treated the residue with exclusions and residue checks; finding the writers took one tree comparison per suspect.
- Impact: no suite is excluded, and a full run leaves the tree unchanged.

### OBS-007 – The typed logger caught what the count had missed

- Type: worked
- Evidence: BL-008
- Observation: the follow-up named a handful of calls; 121 were found, and replacing pino's `Logger` type with a `(message, context)` interface surfaced four casts and one call in a sixth file.
- Interpretation: a type is a stronger guard than a source scan; the scan remains for files outside the typed modules.
- Impact: the compiler now rejects the old argument order in those modules.

### OBS-008 – The staging deploy stopped at an interactive sign-in

- Type: friction
- Evidence: REQ-004, REQ-005, BL-018 history (blocked 2026-12-09T06:22:40Z, unblocked 20:50:10Z), `evidence/bl-018-staging-e2e.md`
- Observation: the human confirmed the staging steps at 03:53Z. The first preparation check found that `gcloud auth print-access-token` needs a new sign-in; the staging pre-deploy hook depends on that token. Two terminals opened for the sign-in timed out (25 minutes, then 117 minutes) without an answer. The human signed in and ran the `--all` deploy about 15 hours after the confirmation.
- Interpretation: the credential check belongs before the confirmation question, so that the sign-in and the confirmation happen in the same visit.
- Impact: about 17 hours between the confirmation and the end of the staging validation; the deploy's own output was not captured, because the human ran it.

### OBS-009 – The dry run prints execution wording

- Type: friction
- Evidence: `evidence/bl-018-staging-e2e.md` (S4)
- Observation: under `--dry-run` the orchestrator prints `[brat:docker] Executing remotely: ssh …` for each compose command and ends with "Deployment complete: 19 succeeded, 0 failed". Nothing ran: the remote listing, containers and images were identical before and after.
- Interpretation: the BL-006 fix is correct; the wording still makes a reader doubt it.
- Impact: none on staging; a follow-up candidate.

### OBS-010 – Staging found a fourth defect that a test had confirmed as correct

- Type: failure
- Evidence: BL-018 S3, commit `0560b2da`, `docker-compose-strategy-single-service-remote.spec.ts`
- Observation: the first single-service deploy on staging failed with "network bitbrat-network declared as external, but could not be found". The minimal compose file named the network by its compose key; staging's network is `bitbrat-staging-network`. The BL-004 test fixture had exactly that form, and the assertion written for it expected the key.
- Interpretation: the assertion was copied from what the code produced, not derived from what Docker needs. A recording runner cannot notice that; one real run can.
- Impact: one failed attempt that changed no container, one fix with four failing-first tests, one extra deploy attempt.

### OBS-011 – Graceful shutdown measured on staging

- Type: worked
- Evidence: BL-018 S2
- Observation: `docker stop` of utility, scheduler and story-engine-mcp returned in 0.20 s, 0.24 s and 0.17 s with exit code 0; `close()` took 24, 18 and 15 ms. Before the sprint each stop took 10 s and ended in SIGKILL. tool-orchestrator recorded each stop and reactivated the tools after the start.
- Interpretation: the 8 s default of `BIT_SHUTDOWN_TIMEOUT_MS` has a wide margin.
- Impact: three sprints of "exit 137 is pre-existing" notes end here.

### OBS-012 – The step run by the human left no record

- Type: friction
- Evidence: REQ-005, `evidence/bl-018-staging-e2e.md` (S1)
- Observation: the human ran the `--all` deploy. Its result could be verified afterwards from checksums, image and container times and the code inside the containers, but its duration, result line and stop-phase time could not be recovered; Docker's event history returned nothing.
- Interpretation: verification after the fact covers "what runs now", not "how the deploy went".
- Impact: the stop-phase comparison against the 4–5 minute baseline is still open.

## Partnership Review

### PART-001 – Decisions answered in one message

- Human contribution: answered six numbered decisions (D1, D2, D3, D6, D8, D9) in one short message, including the scope cut to P1 and P2.
- LLM contribution: the plan put each decision as a numbered question with a recommendation and the consequence of each answer.
- Handoff quality: effective
- Improvement: keep numbered decisions with a default; nothing to change.

### PART-002 – Staging steps confirmed with their effects named

- Human contribution: confirmed five exact steps and chose to restore the four old files on the branch.
- LLM contribution: listed each step with its disruptive effect and the safeguards; limited the run to the list.
- Handoff quality: mixed
- Improvement: check every interactive prerequisite (here the `gcloud` token) before asking, and name it in the question when it is missing.

### PART-003 – Kept base, later restored

- Human contribution: decided to keep the branch base (D1) and later to restore the four files on the branch (D10).
- LLM contribution: showed what a deploy and a PR from the old files would do before each decision.
- Handoff quality: effective
- Improvement: present the "restore on the branch" option in the first question; it would have saved one round.

### PART-004 – The human removed the blocker and ran the deploy

- Human contribution: signed in to `gcloud`, ran the `--all` deploy from the sprint worktree and said so in one line.
- LLM contribution: verified the deployed code against the worktree before continuing, ran only the remaining confirmed steps, and recorded what could not be verified.
- Handoff quality: mixed
- Improvement: when the human runs a step from the plan, ask for (or capture) its output; a `tee` into the evidence folder is enough.

## Follow-up Candidates

### FOLLOW-001 – Measure the stop phase of the next `--all` deploy

- Rationale: the 4–5 minute stop phase should now take seconds, but the one deploy of this sprint stopped Sprint 73 containers and its output was not recorded.
- Suggested owner: partnership
- Priority: low
- Related evidence: `evidence/bl-018-staging-e2e.md` (S1, S2)

### FOLLOW-002 – Apply the launcher entry in `.mcp.json`

- Rationale: the configured `npm run brat -- dev-mcp start` command still fails in a worktree without a build; the launcher fixes it but the file is the human's (D6).
- Suggested owner: human
- Priority: medium
- Related evidence: request-log BL-005 (entry: `node tools/brat/bin/dev-mcp.js --context staging`)

### FOLLOW-003 – Deploys read the secure directory of the wrong environment name

- Rationale: context deploys take the secure directory name from `options.env || target.env || 'local'`, so a staging deploy syncs the deploying checkout's `.secure.local/`; `down()`, `ps()` and `logs()` on remote contexts also run the remote cleanup and sync.
- Suggested owner: llm
- Priority: medium
- Related evidence: `tools/brat/src/orchestration/docker/orchestrator.ts` (lines 557, 630, 746); remote `/opt/bitbrat-staging/.secure.local`

### FOLLOW-004 – Provisioning an agent-dev context overwrites the repository's `.env.brat`

- Rationale: `scaffoldEnvironment` writes the repository root's `.env.brat` for every provisioned context.
- Suggested owner: llm
- Priority: medium
- Related evidence: `tools/brat/src/commands/context/create.ts:544`; BL-013

### FOLLOW-005 – Dry-run wording and remaining local hooks

- Rationale: the dry run prints "Executing remotely" and "Deployment complete"; local hooks still run in a dry run (outside D5).
- Suggested owner: llm
- Priority: low
- Related evidence: OBS-009; BL-006

### FOLLOW-006 – Four logger calls with an object as the only argument

- Rationale: `modules/gateway/tool-gateway.ts` lines 1309, 1311, 1396 and 1398 pass an object variable as the only argument; listed for a human decision in BL-008. On staging each tool execution writes two log lines whose `msg` is an object (`tool.invocation`, `tool_gateway.tool_execution_success`).
- Suggested owner: human
- Priority: low
- Related evidence: BL-008 evidence; `evidence/bl-018-staging-e2e.md` (S6)

### FOLLOW-007 – Docker-unavailable pattern in `jest.config.js` drops suites by name

- Rationale: `docker-compose.*\.test\.ts` is dropped when `docker info` fails; three older suites match and were not checked for whether they need Docker.
- Suggested owner: llm
- Priority: low
- Related evidence: BL-017 deviation

### FOLLOW-008 – `context-adapter.test.ts` alone did not finish in 9.5 minutes

- Rationale: the suite passes in the full run; alone it hung. Not investigated.
- Suggested owner: llm
- Priority: low
- Related evidence: request-log BL-013

### FOLLOW-009 – Token-authenticated chat appears as `api-gateway:anonymous`

- Rationale: `mcp_operation.started` on staging shows `userId: api-gateway:anonymous` for a chat sent with a token. Not investigated.
- Suggested owner: partnership
- Priority: low
- Related evidence: staging log read 2026-12-08 (BL-011)

### FOLLOW-010 – Deferred stretch items and broken links

- Rationale: BL-014, BL-015 and BL-016 stay open; 21 broken documentation links already existed in documents this sprint touched.
- Suggested owner: partnership
- Priority: low
- Related evidence: backlog.yaml; `validate_deliverable.sh` link check

### FOLLOW-011 – The main checkout still carries the old `architecture.yaml`

- Rationale: `unjust/crankle-floodpants` at `0e1694a4` names a staging host that no longer resolves and has no `tool-orchestrator`; a deploy from that checkout would differ from one from main. Not touched (D1).
- Suggested owner: human
- Priority: medium
- Related evidence: execution-plan §2.1; BL-020

### FOLLOW-012 – `context-pack` reports unhealthy on staging

- Rationale: its health-check URL answers 404; recorded since Sprint 70 and still true after this sprint's deploy.
- Suggested owner: llm
- Priority: low
- Related evidence: `evidence/bl-018-staging-e2e.md` (S1, end state)
