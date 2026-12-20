# Retrospective – sprint-381-td8yje

## Outcome Summary

Goal: replace the proof-of-concept tool namespaces with capability namespaces and purpose views defined in architecture.yaml, confine `bit.*` to `fleet/<service>`, make advertised names independent of membership, rename 35 tools to `<noun>.<verb>`, and serve llm-bot a purpose-selected tool set. Delivered: all of it, rolled out to staging (BL-016 to BL-018). llm-bot now sees 22 tools from five chat namespaces instead of 38 from four origin namespaces. Two pre-existing defects found during acceptance were fixed at the human's direction (REQ-007): composition execution and the `!crash`/`!bid` reflex tool names. Completion state: complete (normal), declared by the human on 2026-12-20 (Request 10).

## Observations

### OBS-001 – The drift prediction matched the staging report exactly

- Type: worked
- Evidence: `evidence/bl-016-predict-drift.js`, `evidence/bl-016-drift-report.jsonl`, `evidence/bl-016-rollout.md`
- Observation: Running the compiled resolver over the pre-deploy backup predicted 289 drifted rows; report mode logged 283, identical by ID and value; the 6 others were own-tool rows the startup sync had already deleted.
- Interpretation: Report mode before apply, checked against an offline prediction, made the apply step low-risk.
- Impact: Apply ran with 0 failures and left 0 drift.

### OBS-002 – Composition execution had never worked in tool-orchestrator

- Type: surprise
- Evidence: `evidence/bl-017-composition.md`; commit `7368b444`
- Observation: `ToolGateway.executeSequential` called each constituent tool with the composition's input, ignoring steps and bindings (since Sprint 60). tool-orchestrator built a `CompositionExecutor` but never used it, and its tool adapter was async while the executor looks tools up synchronously.
- Interpretation: grockle was never exercised end to end after the move to tool-orchestrator; unit tests covered the toolIds loop, not the spec.
- Impact: BL-017 blocked until the human chose to fix it; the fix added a spec-aware runner.

### OBS-003 – Testing against the real tool output found a second spec bug

- Type: surprise
- Evidence: `src/apps/state-engine.ts` (`state.get` result shape); `examples/compositions/image-generate-with-notes.yaml`
- Observation: The notes pointer `/retrieve_notes/text/json/value` (inherited from grockle) could never match, because `state.get` returns `{<key>: snapshot|null}`.
- Interpretation: A unit test with a hand-made tool reply would have hidden this; the test was rewritten to use the real reply shape.
- Impact: Notes are now used; on staging the notes branch ran.

### OBS-004 – Reflexes using tools had been broken before the sprint

- Type: surprise
- Evidence: `evidence/bl-018-staging-acceptance.md`; `evidence/bl-018-reflex-tool-ids.sql`
- Observation: All 7 tool-based reflex rows stored `mcp_<name>`; tool-orchestrator looks up exact IDs (`mcp:<name>`), so every one returned 404. Loki showed no reflex tool invocations in the previous 3 days.
- Interpretation: The acceptance check "reflexes still execute" exposed an existing failure rather than a regression.
- Impact: Two rows rewritten (REQ-007); 5 OBS rows remain broken (no registry tools).

### OBS-005 – A namespace rewrite does not reach connected clients

- Type: friction
- Evidence: `evidence/bl-018-staging-acceptance.md` (llm-bot 10, then 15, then 22 tools after restart)
- Observation: The apply sync rewrote rows without publishing a tool event, so llm-bot kept a stale list until `docker restart`.
- Interpretation: Rollouts that change namespaces need a consumer restart until the sync publishes an event.
- Impact: One unplanned restart; follow-up FOLLOW-002.

### OBS-006 – `composition.register` cannot store on Postgres

- Type: failure
- Evidence: `evidence/bl-017-composition.md` finding 1
- Observation: The registry's record shape and `PostgresCompositionStore.put`'s required fields disagree, so every register call fails.
- Interpretation: Compositions have been added by hand-written SQL only.
- Impact: BL-017 used SQL inserts/updates with backups (deviation 2).

### OBS-007 – A shell command printed a short-lived gcloud access token into the session

- Type: failure
- Evidence: REQ-007 closeout turn
- Observation: A diagnostic `gcloud auth print-access-token 2>&1 >/dev/null | head` printed the token, because the redirections sent the token to the pipe. The token went nowhere outside the session.
- Interpretation: Token checks must discard all output (`>/dev/null 2>&1`) and use only the exit code.
- Impact: None known; the token expires within an hour.

### OBS-008 – admin-ui was down for ~9 hours after the rollout without being noticed

- Type: failure
- Evidence: request-log Request 8; deploy log warnings "The \"ADMIN_UI_SESSION_SECRET\" variable is not set"
- Observation: The `--all` deploy reported 20 succeeded while admin-ui exited at startup for missing settings. Its overlay and secrets lived only in the Sprint 75 worktree. The human noticed it, not the acceptance checks.
- Interpretation: Git-ignored staging config spread across worktrees makes each deploy depend on which checkout runs it; "deployment succeeded" does not mean "running".
- Impact: admin-ui unavailable on staging from 2026-12-19 15:31Z until 2026-12-20 00:45Z; the verification report overstated the result until corrected.

## Partnership Review

### PART-001 – One approval for all staging writes (P-7)

- Human contribution: Approved the full write list once (REQ-006) and re-authenticated gcloud.
- LLM contribution: Listed every write with backups, dry runs and checks; stopped at the two pre-existing failures instead of working around them.
- Handoff quality: effective
- Improvement: Include "restart consumers after apply" in future namespace write lists.

### PART-002 – Decisions on pre-existing defects

- Human contribution: Chose "fix now" for compositions and "fix the names" for reflexes (REQ-007).
- LLM contribution: Presented each defect with options, cause and evidence; applied each decision with backups and verification.
- Handoff quality: effective
- Improvement: none.

## Follow-up Candidates

### FOLLOW-001 – Fix `composition.register` on Postgres

- Rationale: The only supported way to add a composition is broken; SQL inserts bypass validation.
- Suggested owner: llm
- Priority: high
- Related evidence: `evidence/bl-017-composition.md` finding 1

### FOLLOW-002 – Publish a tool event when the namespace sync rewrites rows

- Rationale: Clients keep stale tool lists after a rollout.
- Suggested owner: llm
- Priority: medium
- Related evidence: OBS-005

### FOLLOW-003 – Remove the duplicate per-row sync in apply mode

- Rationale: Every rediscovery writes twice and logs twice.
- Suggested owner: llm
- Priority: low
- Related evidence: `evidence/bl-016-rollout.md`

### FOLLOW-004 – Decide the OBS reflexes

- Rationale: 5 reflexes name tools that have no registry rows.
- Suggested owner: human
- Priority: low
- Related evidence: `evidence/bl-018-staging-acceptance.md`

### FOLLOW-005 – Make image.generate_with_notes read the caller's notes

- Rationale: The notes key is hard-coded to one test user.
- Suggested owner: partnership
- Priority: low
- Related evidence: `examples/compositions/image-generate-with-notes.yaml`

### FOLLOW-006 – Fix or remove `ToolRegistry.importFromBit`'s name heuristic

- Rationale: It mis-reads dotted names; no caller today.
- Suggested owner: llm
- Priority: low
- Related evidence: request-log Request 5 (BL-012)

### FOLLOW-007 – Make deploys fail when a container exits after start, and keep one source for staging overlays

- Rationale: A deploy reported success while admin-ui crash-exited; staging overlays and secrets differ between worktrees.
- Suggested owner: partnership
- Priority: high
- Related evidence: OBS-008; request-log Request 8
