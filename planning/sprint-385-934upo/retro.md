# Retrospective – sprint-385-934upo

## Outcome Summary

Injected events keep their raw properties from `event.send` to PostgreSQL, while `v`, `ingress.principal` and `routing` stay under gateway control. All four backlog items are done.

## Observations

### OBS-001 – A field list dropped data without any signal
- Type: failure
- Evidence: `e28eaac9`; `ingress-security.test.ts` "should preserve all event fields from payload"
- Observation: The gateway rebuilt events from a fixed field list. An existing test claimed to cover all fields but used only the listed ones.
- Interpretation: The test mirrored the implementation instead of the event contract.
- Impact: `externalEvent`, `qos`, `metadata` and `errors` were lost since Sprint 39.

### OBS-002 – agent-dev from a sprint worktree builds the main checkout
- Type: surprise
- Evidence: `tools/brat/src/orchestration/docker/orchestrator.ts:1096`; image built by `agent_dev.start` lacked this sprint's code
- Observation: The orchestrator runs compose with `--project-directory .`, so the build context `../..` resolves two levels above the worktree, which is the main checkout.
- Interpretation: Local and agent-dev deployments from any worktree may validate the wrong code.
- Impact: A successful agent-dev deployment would have been false evidence.

### OBS-003 – agent-dev cannot build a service image
- Type: friction
- Evidence: `agent_dev.start` failed at `build --pull api-gateway` with "pull access denied" for `bitbrat-base:latest`
- Observation: The service build uses `--pull`, which looks for the local-only base image in a registry.
- Interpretation: Single-service agent-dev starts fail with the default Docker builder.
- Impact: The runtime check moved to standalone containers.

## Partnership Review

### PART-001 – Plan amended before approval
- Human contribution: Committed the protocol update and approved the amended plan with its exception.
- LLM contribution: Added three behavior notes to the plan before asking for approval.
- Handoff quality: effective
- Improvement: Check Docker disk space during planning when a runtime check is planned.

## Follow-up Candidates

### FOLLOW-001 – Build worktree deployments from the worktree
- Rationale: Worktree deployments build the main checkout's code (OBS-002).
- Suggested owner: partnership
- Priority: high
- Related evidence: OBS-002

### FOLLOW-002 – Do not use `--pull` for service images on the local base image
- Rationale: agent-dev starts fail (OBS-003).
- Suggested owner: partnership
- Priority: high
- Related evidence: OBS-003

### FOLLOW-003 – `mapTwitchEnrichment` reads `externalEvent.payload`
- Rationale: The type has `metadata` and `rawPayload`, not `payload`, so EventSub display names are not mapped.
- Suggested owner: partnership
- Priority: medium
- Related evidence: `src/services/auth/enrichment.ts:204`

### FOLLOW-004 – Decide what `PERSISTENCE_INCLUDE_RAW_PAYLOADS=false` should remove
- Rationale: It removes only `payload`; `externalEvent.rawPayload` and `message.rawPlatformPayload` are still stored, for real events too.
- Suggested owner: human
- Priority: medium
- Related evidence: `src/common/events/persistence-snapshots.ts`
