# Retrospective – sprint-70-5nkkqh

## Outcome Summary

Goal: event-driven synchronization between Bits and tool-orchestrator via `internal.bit.started.v1` / `internal.bit.stopped.v1`, with circular-import prevention and feature flags. Delivered all 14 backlog items, including the human-added BL-012 (DocumentStore nested-path queries), BL-013 (registration acks, REQ-009) and BL-014 (llm-bot outage fix and self-import cleanup, REQ-010). The sprint branch runs on staging with both flags ON. Live scenarios 1–5 passed, plus an unplanned mass-restart scenario. Accepted exceptions: scenario 6 (flags off) was waived on staging (REQ-007), and the deploy path changed to `bit deploy --all --loki` (REQ-008). Completion state: the human declared "Sprint complete" on 2026-12-02 (completionMode `normal`, REQ-013). The 367 self-import rows were deleted on staging (REQ-011) and the staging flag overlays copied to the main checkout (REQ-012). The PR is human-owned and not yet created.

## Observations

### OBS-001 – Staging E2E found a defect that unit tests could not

- Type: surprise
- Evidence: verification-report.md §3.1; commit `59d71221`
- Observation: api-gateway overrides `Bit.start()` without calling `super.start()`, so it published the MCP registration but no lifecycle events. All BL-003 unit tests exercised the base class directly and passed.
- Interpretation: tests on a base-class hook cannot catch subclasses that bypass the hook. A cross-cutting guard (a source scan of `src/apps`) is the cheapest way to cover all subclasses.
- Impact: 1 of 18 Bits would have been invisible to lifecycle discovery after rollout. Fixed and re-verified live.

### OBS-002 – Live data falsified one planned pass condition

- Type: surprise
- Evidence: verification-report.md §3, scenario 4 note
- Observation: the plan's scenario 4 condition ("no `lastUpdatedAt` bump on self-import rows") could never hold. The pre-existing HealthUpdater rewrites every tool at startup and every 5 minutes.
- Interpretation: pass conditions written against assumed write paths need a check of what else writes the same field. `importedAt` is written only on import.
- Impact: the criterion was corrected during execution; no false failure or false pass was recorded.

### OBS-003 – brat single-service deploys do not work against remote hosts

- Type: friction
- Evidence: REQ-008; verification-report.md §5
- Observation: `bit deploy <svc> --context staging` failed: the local temp compose path was passed to the remote host, the file has no `bitbrat-base` service, and its `build.context: ../..` resolves wrongly. A first partial fix was drafted, found insufficient, and reverted.
- Interpretation: the documented single-service workflow is local-only in practice. Staging is only deployable with `--all`.
- Impact: the planned 4-service blast radius was impossible. The human directed `--all --loki`, which restarted the full stack twice.

### OBS-004 – Docker contexts pool env overlays

- Type: surprise
- Evidence: REQ-007; `EnvironmentResolver.resolve()` reads all `env/<ctx>/*.yaml`
- Observation: per-service overlay files are merged into one `.env.brat` shared by every container.
- Interpretation: "enable the flag for test Bits only" is not achievable through overlays on docker contexts; only which containers get recreated controls exposure.
- Impact: flag placement moved to `global.yaml` to reflect its real scope; the guide documents it.

### OBS-005 – JetStream durability made lifecycle robust to orchestrator downtime

- Type: worked
- Evidence: verification-report.md §3.1 mass-restart result
- Observation: `stopped` events published while tool-orchestrator was being replaced were retained and processed in order by the new instance; deprecate-then-reactivate counts matched for all 17 Bits.
- Interpretation: durable consumers with deliver-all (the nats.js default) remove the startup-order race between Bits and the orchestrator.
- Impact: no ordering guard was needed beyond the instanceId stale checks already built.

### OBS-006 – Read-only staging probes de-risked the design before code

- Type: worked
- Evidence: REQ-005/006 entries; BL-004, BL-007, BL-012 evidence
- Observation: read-only checks found the persisted self-registration record (watcher-path self-import), the live `MCP_AUTH_TOKEN` requirement (`mcpAuth` parity gap), and the real tool-registry schema before or during implementation.
- Interpretation: inspecting the target environment early turned three would-be deployment failures into design inputs.
- Impact: the first staging deploy needed no lifecycle-logic changes; only the api-gateway subclass gap surfaced.

### OBS-007 – The legacy registration handler never acks

- Type: surprise
- Evidence: staging logs `message_consumer.dedupe.drop` ×22; scheduler record rewritten at 14:55:23
- Observation: `internal.mcp.registration.v1` is consumed with the default `explicit` ack and never acked; in-process dedupe masks the 60 s redelivery until the orchestrator restarts.
- Interpretation: a latent at-least-once bug, harmless only because of the dedupe cache and the signature check.
- Impact: one redundant record write and reconnect after an orchestrator restart. Fixed after the human asked (BL-013, `3836cf90`): explicit ack in `finally`, the same fix in tool-gateway, and a source guard over all 26 subscriptions. Staging shows 0 outstanding and 0 redelivered.

### OBS-008 – Concurrent lifecycle handlers raced on the same Bit

- Type: failure
- Evidence: verification-report.md §3.3; commit `82b8cba1`
- Observation: started(new) and stopped(old) for query-analyzer were delivered 1.5 ms apart on separate subscriptions after an orchestrator restart. The stale-stop guard read pre-write state, and a running Bit was deprecated and disconnected. The earlier mass restart had passed only by timing.
- Interpretation: check-then-act guards on shared state need serialization per entity whenever related events arrive on independent subscriptions. Unit tests exercised each handler sequentially and could not show this.
- Impact: a real outage mode for any rolling restart that overlaps an orchestrator restart. Fixed with per-Bit serialization and race tests, and re-verified on staging.

### OBS-009 – Staging validation never exercised a chat reply

- Type: failure
- Evidence: REQ-010; Loki llm-bot history (last success 2026-11-30T02:51Z; 6 of 6 requests failed since 03:17Z)
- Observation: llm-bot had failed every request since the Sprint 68 namespacing deploys, before any Sprint 70 code reached staging. BL-010 verified discovery and lifecycle state only; llm-bot received no traffic during that window, so the sprint was handed off twice with the platform's main user path broken.
- Interpretation: a plumbing sprint that changes what the LLM's tool list is built from still needs one user-visible round trip in its staging checks. "All tools active, no handler errors" does not prove the model accepts the list.
- Impact: the human found the outage by chatting after deploy. Fixed in BL-014 together with the cleanup.

### OBS-010 – Deprecation never hid tools from clients

- Type: surprise
- Evidence: `loadToolsFromRegistry()` uses `queryTools({})`; `getMcpServer()` and `getMcpServerForNamespaces()` had no status filter; BL-014 tests
- Observation: tool-orchestrator served every registry row regardless of status. Sprint 70's stop handling deprecated a stopped Bit's tools and reloaded the cache, but llm-bot still received them. Deprecating the self-import rows would also have changed nothing for llm-bot.
- Interpretation: the BL-006 acceptance ("cache refreshed after deprecation") checked an internal step, not what a client sees.
- Impact: found before the staging write, reported, and the human chose filter + deprecate. Fixed in BL-014. The first filter (active only) then left llm-bot with 74 of 278 tools after a deploy: llm-bot connected while other Bits were between stop and restart, and it lists tools only on connect. The filter now keeps serving tools deprecated by a Bit stop; hiding them needs live list updates (FOLLOW-010).

## Partnership Review

### PART-001 – Scope addition: nested-path DocumentStore queries

- Human contribution: asked for the effort estimate, then chose to include it (REQ-003).
- LLM contribution: estimate, design with byte-identical single-segment SQL, validation, index migration, and staging SQL parity checks.
- Handoff quality: effective
- Improvement: none needed; asking for effort before committing kept the decision informed.

### PART-002 – Environment redirection (agent-dev → staging)

- Human contribution: redirected to staging when agent-dev failed and supplied SSH access (REQ-005/006).
- LLM contribution: adopted a read-only probing discipline, recorded the shared-environment rules in memory, and asked for deploy-plan confirmation.
- Handoff quality: effective
- Improvement: state the staging deploy path (`--all` only) in project docs so plans don't assume single-service deploys.

### PART-003 – Deploy-path decision under a tooling failure

- Human contribution: first chose "stop", then directed `bit deploy --all --loki --context staging`.
- LLM contribution: diagnosed the single-service bug and presented options with blast radius. Reverted an insufficient partial fix instead of shipping it.
- Handoff quality: mixed. The first question omitted that infrastructure restarts on `--all` are routine for this staging environment, which may have made "stop" look safer than it was.
- Improvement: when presenting deploy options, include how the environment is normally deployed (evidence: all containers shared the same uptime).

### PART-004 – gcloud re-authentication

- Human contribution: performed the interactive `gcloud auth login`.
- LLM contribution: identified that the pre-deploy hook needed a local token and that no hook-skip flag exists; did not substitute another account's credentials.
- Handoff quality: effective
- Improvement: check `gcloud auth print-access-token` before the first staging deploy.

### PART-005 – Asking "why" on a logged finding

- Human contribution: asked why registration messages were not acked and whether it could be fixed (REQ-009).
- LLM contribution: root-caused the ack default, scanned all subscriptions, fixed and guarded, and verified via JetStream consumer state. The verification deploy then exposed the coordinator race, which was fixed before re-handoff.
- Handoff quality: effective
- Improvement: when a staging run passes partly by timing (mass restart, deploy 2), say so explicitly and test the concurrent interleaving deliberately.

### PART-006 – Outage report, trace tool, and a corrected cleanup option

- Human contribution: reported the missing reply with a trace id, pointed to the BitBrat trace tool, approved the fix and cleanup, then chose the cleanup variant after the correction (REQ-010).
- LLM contribution: traced the failure to the provider name limit, dated it before Sprint 70 from Loki history, and found during implementation that deprecation would not hide rows; asked again before writing to staging instead of acting on the earlier approval.
- Handoff quality: mixed. The first answer offered "deprecate the rows" as an unblock without checking how tools are served; the correction came before any write.
- Improvement: before proposing a data fix, confirm the read path the fix relies on (here, whether `status` is filtered when tools are served).

## Follow-up Candidates

### FOLLOW-001 – Fix single-service docker deploys to remote hosts

- Rationale: staging can only be deployed with `--all`, which restarts infrastructure.
- Suggested owner: llm
- Priority: high
- Related evidence: OBS-003; verification-report.md §5

### FOLLOW-002 – Ack `internal.mcp.registration.v1` in tool-orchestrator (DONE in-sprint, BL-013)

- Rationale: removes 60 s redeliveries and the post-restart redundant write.
- Suggested owner: llm
- Priority: done
- Related evidence: OBS-007; `3836cf90`

### FOLLOW-003 – Make Bits exit after SIGTERM

- Rationale: every stop/restart currently waits 10 s for SIGKILL (exit 137).
- Suggested owner: llm
- Priority: medium
- Related evidence: verification-report.md §5, scenario 3

### FOLLOW-004 – Sprint 71 lifecycle items

- Rationale: heartbeat/crash detection; reactivate on re-import instead of on restart; remove the stale `tool-gateway` record (needs human approval for staging deletions). The 367 self-import rows were deleted on 2026-12-02 (REQ-011).
- Suggested owner: partnership
- Priority: high
- Related evidence: README.md follow-ups; BL-006 known limitation

### FOLLOW-005 – Make `bit deploy --dry-run` side-effect-free on remote contexts

- Rationale: it currently rsyncs hooks and scp's secure files.
- Suggested owner: llm
- Priority: medium
- Related evidence: REQ-006

### FOLLOW-006 – Stop agent-dev e2e test from provisioning into the repo

- Rationale: every full `npx jest` leaves `env/agent-dev-*` and `.brat/ephemeral-contexts.yaml` residue.
- Suggested owner: llm
- Priority: low
- Related evidence: REQ-005; closeout cleanup

### FOLLOW-007 – Investigate MCP resource discovery errors (scheduler, event-router)

- Rationale: resources from those servers are not listed.
- Suggested owner: llm
- Priority: low
- Related evidence: verification-report.md §5

### FOLLOW-008 – Tell the user when llm-bot fails

- Rationale: on an llm-bot error the event reaches egress with no text and ingress-egress drops it (`integration-bit.egress-missing-text`), so the user sees silence for a hard failure.
- Suggested owner: llm
- Priority: medium
- Related evidence: REQ-010 trace 66f16f5e-...

### FOLLOW-009 – Shrink and budget the LLM tool list

- Rationale: llm-bot sends every served tool (about 290 after BL-014) to the model, including `bit.*` admin tools of every Bit. tool-orchestrator's 128-character cap also ignores the `mcp_` prefix clients add; llm-bot now bounds names itself.
- Suggested owner: partnership
- Priority: medium
- Related evidence: OBS-009; BL-014

### FOLLOW-010 – Push tool-list changes to connected MCP clients

- Rationale: tool-orchestrator builds a fixed tool list per MCP session and never sends `tools/list_changed`, so llm-bot keeps whatever it saw at connect (a startup race and the reason stopped Bits' tools must stay served). llm-bot's `McpClientManager` already handles the notification.
- Suggested owner: llm
- Priority: medium
- Related evidence: OBS-010; BL-014 deploy 5 (74 of 278 tools)

