# Retrospective – sprint-384-kmvcr4

## Outcome Summary

Goal: fix the registration of compositions, and other bugs that recent sprints found and deferred. All approved items were implemented and checked on staging; `verification-report.md` lists the evidence and the points that were only partly observed.

## Observations

### OBS-001 – A tool that reported success did nothing

- Type: failure
- Evidence: REQ-005 to REQ-007; BL-024, BL-026
- Observation: `agent.sendProgressUpdate` had lost its registry row in Sprint 68, and the replacement in tool-orchestrator returned success without sending anything.
- Interpretation: a stub that claims success hides a missing feature from tests, logs and people.
- Impact: the feature was unavailable for many sprints without an error.

### OBS-002 – One base-class fault showed up as several unrelated bugs

- Type: surprise
- Evidence: BL-022, BL-023
- Observation: handlers on base-class Bits did not get the caller's identity. That broke the progress tool's design, image-gen's rate limit and its logs.
- Interpretation: the human's question about the base class led to one fix instead of a workaround per tool.
- Impact: three symptoms fixed together, plus two prompt faults found by testing with a real client.

### OBS-003 – Two accepted criteria contradicted each other

- Type: friction
- Evidence: BL-001 and BL-002 criteria; `evidence/bl-001-staging.cjs`
- Observation: BL-001 wanted a newly registered composition to be callable; BL-002 refuses anything unmapped, which includes every newly registered composition.
- Interpretation: the conflict was visible when the rule was chosen, but was only noticed during implementation.
- Impact: the call was proven with a copy of a mapped composition. Real users meet this too: `open-stream-pop`, registered on staging on 2026-12-23, cannot be called.

### OBS-004 – Grouping staging checks collided with an item dependency

- Type: friction
- Evidence: backlog tool refusal for BL-007; REQ-009
- Observation: the plan put all code before one rollout, but BL-007 depended on BL-001, which only staging could close.
- Interpretation: a dependency on an item that closes at rollout splits the rollout in two.
- Impact: a second tool-orchestrator deploy.

### OBS-005 – Staging changed between two work periods

- Type: surprise
- Evidence: request log, REQ-009
- Observation: containers had been recreated and a composition added while the agent was idle. Container logs from the first checks were gone; Loki still had them.
- Interpretation: rechecking state before continuing was necessary, and Loki is the durable source.
- Impact: none lost.

### OBS-006 – The cause of the oauth test failure stays unknown

- Type: failure
- Evidence: BL-009
- Observation: 40 repeats, 20 of them beside the full suite, and 200,000 direct round trips showed no failure.
- Interpretation: without the original output there is nothing to work from.
- Impact: closed as stable, with no code change.

### OBS-007 – The model followed instructions that were wrong

- Type: surprise
- Evidence: REQ-010; `open-stream-pop`; commit df588c88
- Observation: llm-bot wrote a composition whose tools could not be found. It had used the names that the `composition.register` description told it to use, and that registration accepts.
- Interpretation: a tool description is part of the interface; nothing tested that following it leads to a working composition.
- Impact: BL-001 was reopened after it had been marked done. The same run exposed a cached tool row that the first staging check missed, because its two versions used the same tools.

### OBS-008 – A model cannot know what an MCP tool's reply looks like

- Type: friction
- Evidence: `open-stream-pop`, step `show_pop`
- Observation: the composition reads JSON from `obs-get-scene-item-id`, which returns a sentence. Tool listings carry input schemas, not reply formats.
- Interpretation: an author who has not seen a reply has to guess.
- Impact: the composition would fail even with correct tool names.

## Partnership Review

### PART-001 – Decisions before code

- Human contribution: chose the rules (refuse unassigned tools, notes key, utility Bit, base class, limit of 3) and approved each stage.
- LLM contribution: investigated, recommended, and stopped at the plan and at the first staging write.
- Handoff quality: effective
- Improvement: when a rule is chosen, list the acceptance criteria it changes in the same message.

## Follow-ups

### FOLLOW-005 – Finish `open-stream-pop`

- Rationale: OBS-008. With OBS running, read the scene item IDs of `booya` and `bro` in scene `Pops` (`mcp:obs-get-scene-items`), then register a version 3 that uses fixed IDs (wat 2, fail 6, biff 4) and run it.
- Suggested owner: partnership
- Priority: medium

### FOLLOW-004 – Let a composition author see and test tool replies

- Rationale: OBS-008. For example, a dry run in `composition.register` or structured replies from obs-mcp's lookup tools.
- Suggested owner: partnership
- Priority: medium

### FOLLOW-001 – A way to make a registered composition callable without a release

- Rationale: OBS-003. Today it needs an `architecture.yaml` change and a tool-orchestrator deploy.
- Suggested owner: partnership
- Priority: medium

### FOLLOW-002 – tool-orchestrator's Loki queries fail with a parse error

- Rationale: `loki.query_range.http_error` (400, "unexpected RANGE") is logged about once a second after a start on staging. Not investigated.
- Suggested owner: llm
- Priority: low

### FOLLOW-003 – `verifyState` with a short signature

- Rationale: it throws instead of returning false when the signature has the wrong length (found while reading for BL-009).
- Suggested owner: llm
- Priority: low
