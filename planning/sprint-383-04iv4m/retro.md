# Retrospective – sprint-383-04iv4m

## Outcome Summary

Goal: a plan for integrating the Star Citizen Telemetry Service into BitBrat through a new `star-citizen-gateway` Bit. Delivered: an architecture brief. Not delivered: an execution plan, because the human moved the integration to an app outside this repository (Request 4). No product code changed. Completion state: complete (normal), declared by the human on 2026-12-28.

## Observations

### OBS-001 – The SDK licence restricted the design more than the API did

- Type: surprise
- Evidence: `technical-architecture.md` §1.3; `LICENSES/LicenseRef-StarCitizen-Developer-Terms.txt` in SDK `sc-5.0.4`
- Observation: The Developer Terms say to keep telemetry on the player's device unless the documentation expressly permits a specific transfer and the player enables it. The sprint goal assumed a server-side Bit receiving telemetry.
- Interpretation: Reading the licence with the proto files exposed the conflict before any code was written.
- Impact: Off-device transfer became decision D1, a blocker for a server-side integration.

### OBS-002 – The first draft overstated the licence restriction

- Type: failure
- Evidence: `request-log.md` Request 3; `technical-architecture.md` §1.3, §2.1
- Observation: Draft r1 said the docs do not expressly permit any off-device transfer. The same draft described the documented "External" network setting.
- Interpretation: A legal reading was stated as fact without checking it against the technical docs.
- Impact: Corrected in Request 3 and in the brief at closeout.

### OBS-003 – Nothing in the platform runs on a user's machine

- Type: surprise
- Evidence: `technical-architecture.md` §8
- Observation: The survey found no local agent or bridge. The api-gateway WebSocket accepts any frame type, but persists a snapshot of every frame.
- Interpretation: An external app can connect through api-gateway today at low event rates.
- Impact: Relevant to the external app if it sends events to BitBrat.

## Partnership Review

### PART-001 – Scope moved outside the repository

- Human contribution: asked whether derived events would comply, then decided to build an external app.
- LLM contribution: API and licence analysis, a proposed design, and its tradeoffs.
- Handoff quality: effective
- Improvement: Present licence blockers as soon as they are found, before writing a full design that depends on them.

## Follow-up Candidates

### FOLLOW-001 – Ask RSI about derived events and situation summaries

- Rationale: Only RSI can settle whether an opt-in transfer to a player's own server is allowed. No message has been sent.
- Suggested owner: human
- Priority: high
- Related evidence: `technical-architecture.md` §2.1

### FOLLOW-002 – Consider a cooldown for reflexes

- Rationale: Reflexes have no cooldown or debounce, so any bursty event source can trigger them repeatedly.
- Suggested owner: partnership
- Priority: low
- Related evidence: `src/types/reflex.ts`; `technical-architecture.md` §8
