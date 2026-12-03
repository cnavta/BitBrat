# Retrospective – sprint-71-ygjyxw

## Outcome Summary

Goal: make the Sprint 70 event-driven tool lifecycle resilient: Bit heartbeats, stale-Bit degradation, execution status enforcement, tool lifecycle events and execution metrics, all feature-flagged and validated end to end.

Delivered: all 15 planned items (BL-001 to BL-015, including P2 items BL-012 and BL-013), staging end-to-end validation (BL-016, S1–S8 pass) and four human-directed amendments:
- BL-018: heartbeats expire after a per-message TTL.
- BL-019: 7-day retention for every message on the NATS stream.
- BL-020: tool-orchestrator's MCP tools receive their arguments again (pre-existing bug).
- BL-021: the LLM sees tool parameters again (pre-existing bug).

The branch is deployed on staging with every Sprint 71 flag on. Completion state: awaiting the human's completion declaration. Accepted exceptions: the permanent stream changes on staging (REQ-021/REQ-022) and the +55 % LLM token cost of BL-021 (follow-up).

## Observations

### OBS-001 – Heartbeat and degradation behaved exactly as specified on staging

- Type: worked
- Evidence: REQ-024 (S1–S7), BL-005 to BL-009
- Observation: 18 Bits sent exactly 20 heartbeats each in 10 minutes; handler p95 was 4 ms; a killed Bit was degraded 64 s after the kill (90.5 s of silence against a 90 s timeout) with one `tool.updated` per tool; no false degradation in the healthy window or after any of the three deploys.
- Interpretation: the unit tests' races and timing model matched production behaviour; no tuning was needed.
- Impact: BL-016 needed no code fix for the core sprint scope.

### OBS-002 – The NATS stream kept every message forever

- Type: surprise
- Evidence: REQ-018 (read-only `/jsz`), REQ-020, BL-018, BL-019
- Observation: `ensureStream()` created `BITBRAT` with server defaults (`max_age` 0). `architecture.yaml` declared 7-day retention and NATS 2.10, but nothing applied the retention and staging ran 2.15.3. The NATS architecture doc described limits that were not in effect. Heartbeats would have added about 55k persistent messages a day.
- Interpretation: declared configuration that no code reads drifts silently from reality.
- Impact: two amendments (heartbeat TTL, 7-day `max_age`); a unit test now ties the code default to `architecture.yaml`.

### OBS-003 – nats.js stream updates are read-modify-write

- Type: surprise
- Evidence: `405673ba`, `nats-driver-stream-retention.test.ts` (race tests, mutation-checked), REQ-021
- Observation: `streams.update()` re-reads the stream and sends the whole config back, so two Bits starting together could undo each other's `max_age` or `allow_msg_ttl` change. The fix writes both managed fields in each update and retries once. The real-server race rounds never hit the retry path; the unit tests cover it.
- Interpretation: any setting managed by many processes needs all-fields writes, not single-field patches.
- Impact: avoided a silent loss of the 7-day limit on staging.

### OBS-004 – The first staging deploy failed because the worktree lacked staging secrets

- Type: failure
- Evidence: REQ-023, BL-001 note in REQ-004
- Observation: `.secure.staging/` in the worktree held only the tracked `.gitignore`/`.gitkeep`; the deploy stopped at the secure-file transfer before changing staging. REQ-004 had recorded ".secure.staging was already present", which was true only of the directory.
- Interpretation: a later failure point would have started containers without secrets; the early failure was luck, not design.
- Impact: 9-second failed attempt; fixed by copying the two git-ignored files from the main checkout.

### OBS-005 – No MCP tool argument reached tools served by tool-orchestrator

- Type: surprise
- Evidence: REQ-024 (finding and correction), REQ-026, `2dcff5b9`, staging `generate_image` failures 2026-12-01T21:07Z
- Observation: since Sprint 65 HOTFIX-007, registry tools were registered without a schema (the SDK then passes only `ctx`, which has no arguments) and own tools read arguments from the wrong parameter. Every LLM tool call with arguments failed or ran with `{}`. It surfaced only because `tool.metrics` ignored `toolId` during S6.
- Interpretation: Sprint 70's and this sprint's S8 ("chat gets a reply") could not detect it, because a reply does not prove a tool received its arguments.
- Impact: amendment BL-020 and a third of the sprint's staging time.

### OBS-006 – The LLM saw no tool parameters

- Type: surprise
- Evidence: REQ-026, REQ-028, `c6022872`
- Observation: llm-bot looked schemas up by an id derived from the MCP name; since the Sprint 68 renaming none of 293 lookups matched, so the model saw empty schemas and sent `{}` even when asked for an argument. After BL-021 the same prompt produced `scopeType, scopeValue, includeExpired`.
- Interpretation: this masked OBS-005 in practice: fixing only the argument path would not have helped the LLM.
- Impact: amendment BL-021; +55 % tokens per request (11,117 → 17,182 for the same request).

### OBS-007 – Real-SDK tests reproduced both MCP bugs before any deploy

- Type: worked
- Evidence: `mcp-own-tool-arguments.test.ts` (in-memory transport), mutation runs in REQ-026/REQ-028
- Observation: a client connected to tool-orchestrator's real MCP server over the SDK's in-memory transport reproduced both bugs; 4 of 6 BL-020 tests and the BL-021 schema test fail on the old code. A unit test also caught a shared fallback object in the new schema module before commit.
- Interpretation: mocking `registerTool` (the existing pattern) could not have caught calling-convention bugs.
- Impact: both fixes worked on the first staging deploy.

### OBS-008 – Evidence tooling had gaps during validation

- Type: friction
- Evidence: REQ-024, REQ-026
- Observation: the bitbrat-dev MCP server was not connected all session (a chat script was written instead); Loki showed no new lines for a few minutes after promtail restarted with each deploy (container logs were used instead); a timing micro-benchmark (`performance.test.ts`) failed once under load.
- Interpretation: post-deploy evidence should not depend on Loki in the first minutes.
- Impact: small delays; no evidence lost.

### OBS-009 – Two of the LLM's own statements were wrong before being checked

- Type: failure
- Evidence: REQ-023 timestamp correction; REQ-024 correction ("aggregated tools are not affected")
- Observation: one request-log entry carried an invented timestamp (corrected to the real `date -u` value before commit); REQ-024 first stated that the aggregated path was unaffected, which a test disproved minutes later.
- Interpretation: both came from writing ahead of evidence.
- Impact: corrected in the log; no wrong decision was taken from them.

## Partnership Review

### PART-001 – Retention direction

- Human contribution: rejected "accept 55k heartbeats/day and follow up" and asked for an expiry; later extended it to a 7-day limit across the board.
- LLM contribution: read-only stream inventory, per-message TTL design verified on NATS 2.15.3 and 2.10, read-modify-write race analysis, measured deletion impact (8,464 messages).
- Handoff quality: effective
- Improvement: raise unbounded growth as a blocker in the plan, not as an option list.

### PART-002 – Staging deploy confirmation with permanent effects

- Human contribution: confirmed the amended plan after it stated the irreversible `allow_msg_ttl` and the ~8–10k deleted messages; authenticated gcloud.
- LLM contribution: quantified the effects read-only before asking; recorded the confirmation (REQ-022) and the outcomes (REQ-023).
- Handoff quality: effective
- Improvement: none needed; keep quantifying destructive effects before asking.

### PART-003 – Scope decisions on pre-existing bugs

- Human contribution: chose "fix now + redeploy" for the MCP argument bug and again for the LLM parameter bug, accepting the stated risk (all llm-bot requests could fail on one bad schema).
- LLM contribution: staging evidence (Dec 1 `generate_image` failures), SDK calling-convention proof, a pre-deploy check of all 259 schemas, a rollback plan, and the measured token cost.
- Handoff quality: effective
- Improvement: the second bug was found only after the first redeploy; checking what the LLM actually sends could have surfaced both in one round.

## Follow-up Candidates

### FOLLOW-001 – Copy the Sprint 71 flag overlay to the main checkout

- Rationale: the four flags live only in this worktree's git-excluded `env/staging/tool-orchestrator.yaml`; a deploy from `main` turns them off.
- Suggested owner: partnership (needs human approval)
- Priority: high
- Related evidence: verification-report End state, Sprint 70 REQ-012

### FOLLOW-002 – Reduce the LLM tool payload

- Rationale: llm-bot sends all ~293 tools with schemas on every request (+55 % tokens since BL-021).
- Suggested owner: partnership
- Priority: high
- Related evidence: REQ-028 (`prompt_logs.usage` 11,117 → 17,182)

### FOLLOW-003 – Bits should exit after `close()`

- Rationale: every `docker stop` ends in SIGKILL after 10 s because nothing exits the process and the HTTP server stays open.
- Suggested owner: llm
- Priority: medium
- Related evidence: REQ-024 finding 2, scheduler exit 137

### FOLLOW-004 – Copy `.secure.<context>` into sprint worktrees at sprint start

- Rationale: the first staging deploy failed on missing git-ignored secrets.
- Suggested owner: llm (sprint tooling)
- Priority: medium
- Related evidence: REQ-023, OBS-004

### FOLLOW-005 – End-to-end MCP argument check in validation

- Rationale: "chat gets a reply" did not detect that no tool received arguments for weeks.
- Suggested owner: llm
- Priority: medium
- Related evidence: OBS-005, OBS-006

### FOLLOW-006 – Remove or repair llm-bot's registry schema lookup

- Rationale: it never matches and logs 293 debug lines per request; the MCP schema now carries the parameters.
- Suggested owner: llm
- Priority: low
- Related evidence: REQ-026, `src/common/profiles/llm-profile.ts`

### FOLLOW-007 – `router.dlq.v1` volume

- Rationale: about a third of the stream is DLQ traffic (chat without `@BitBrat`), kept 7 days.
- Suggested owner: human
- Priority: low
- Related evidence: REQ-018

### FOLLOW-008 – Reconcile NATS declarations and docs

- Rationale: `architecture.yaml` names `nats:2.10-alpine` while compose runs `nats:2-alpine` (2.15.3 on staging); `tools/init-nats-streams.ts` and NATS doc §1.3 describe streams that are not used.
- Suggested owner: llm
- Priority: low
- Related evidence: REQ-018, nats-technical-architecture.md

### FOLLOW-009 – Investigate the bitbrat-dev MCP connection failure

- Rationale: `message_send` and `fleet_*` were unavailable all session.
- Suggested owner: human
- Priority: medium
- Related evidence: OBS-008

### FOLLOW-010 – Compositions rewrite `importedAt` on every orchestrator start

- Rationale: breaks `importedAt` as an import signal for compositions.
- Suggested owner: llm
- Priority: low
- Related evidence: REQ-024 finding 3
