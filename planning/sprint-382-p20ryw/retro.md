# Retrospective – sprint-382-p20ryw

## Outcome Summary

Goal: get obs-mcp running on the platform. Delivered on staging: obs-mcp `f8d0ed32` healthy with a `/mcp` health check that also rejects stale images, tools registered under the human's narrowed `automation/stream` mapping, the 5 OBS reflexes repaired, `!quack` verified end to end, and `brat bit deploy` now pulls prebuilt-image Bits. Completion: normal ("Sprint complete", REQ-012). Accepted exceptions: the partial points in verification-report.md (connect-without-restart not observed, on-screen effect not observed by the LLM, image replacement not yet observed).

## Observations

### OBS-001 – Compose `up` kept a stale `:latest` for a prebuilt image

- Type: failure
- Evidence: REQ-003; BL-002 history; commit 6f5686e6
- Observation: The first `bit deploy obs-mcp --context staging` recreated the container on `56b3cb75` because the host already had `obs-mcp:latest`; `docker compose up` pulls only missing images. The human pulled manually.
- Interpretation: Any Bit shipped as a prebuilt registry image silently stays on the first build a host ever pulled.
- Impact: One extra deploy cycle; fixed in BL-007.

### OBS-002 – A permissive health check passed on the wrong image

- Type: surprise
- Evidence: REQ-003; commit 778df8a4
- Observation: With "unhealthy only on 401/5xx", the old image passed because it answers `GET /mcp` with 404; the container showed `healthy` while unable to serve MCP.
- Interpretation: Health checks that accept "any non-error" status need to exclude 404 when the route itself is what is being proven.
- Impact: Status was misleading for one deploy; fixed in BL-006.

### OBS-003 – Testing the health check against the real image found a config dependency

- Type: worked
- Evidence: REQ-002
- Observation: Running `f8d0ed32` locally showed the HTTP server starts only with `MCP_TRANSPORT=sse` (other values fall back to stdio) and that `GET /mcp` returns 400 with a valid token. The exact compose command was then executed in the container with good/bad token and no listener.
- Interpretation: Exercising the real image is cheap and removes guesswork about status codes.
- Impact: The health check was right on the first staging deploy.

### OBS-004 – Namespace narrowing changed the acceptance mid-sprint

- Type: friction
- Evidence: REQ-004, REQ-005, REQ-006
- Observation: The step-4 criterion ("none in `unassigned/obs-mcp`") assumed `obs-mcp:*`; the human had narrowed the patterns, leaving 100 tools unassigned on purpose (99 once media-input-action was added) and `!quack`'s tool unmapped until the human added it.
- Interpretation: Checking each reflex's tool ID against the namespace result, not just the counts, is what caught the gap.
- Impact: One clarification round; no wrong data written.

### OBS-005 – Unassigned tools are still callable

- Type: surprise
- Evidence: REQ-005; `src/apps/tool-orchestrator-service.ts` `/v1/tools/:tool`; `modules/gateway/tool-gateway.ts`
- Observation: The reflex REST path and `ToolGateway.execute` do not consult namespaces.
- Interpretation: `unassigned` hides tools from MCP listings but is not an execution boundary.
- Impact: Tools the human never wants exposed can still be invoked by registry ID with the MCP token.

### OBS-006 – Reflex chat tests must not include `@BitBrat`

- Type: worked
- Evidence: REQ-007
- Observation: The OBS reflexes use exact text matches; `!` commands reach the reflex Bit without the mention (Twitch `!fail`/`!wat` hits proved it), so `!quack` was sent bare.
- Interpretation: The standing "include @BitBrat" chat-check rule applies to llm-bot replies, not to reflex commands.
- Impact: The end-to-end check worked on the first attempt.

## Partnership Review

### PART-001 – Human runs staging deploys, LLM verifies

- Human contribution: Ran each deploy, pulled the image, pasted full deploy output, narrowed tool exposure.
- LLM contribution: Pre-checked gcloud, secure files and the target URL; verified digest, health and registry state after each deploy; prepared dry runs.
- Handoff quality: effective
- Improvement: When an image-only service is deployed, check the host's image digest in the same pre-deploy step so a stale `:latest` is flagged before the deploy, not after.

### PART-002 – Interrupted check during the reflex-log review

- Human contribution: Stopped a running read-only ssh command and re-asked the question.
- LLM contribution: Re-ran the check with an explicit `timeout` and simpler pipeline.
- Handoff quality: mixed
- Improvement: Wrap staging ssh calls in `timeout` by default so a slow connection does not stall the session.

## Follow-up Candidates

### FOLLOW-001 – Gate tool execution on namespace membership

- Rationale: `unassigned/obs-mcp` tools (e.g. `obs-set-stream-service-settings`, `obs-remove-scene`) are callable via `POST /v1/tools/:tool` by anyone with the MCP token.
- Suggested owner: partnership
- Priority: high
- Related evidence: OBS-005; verification-report.md "Deferred / Not in scope"

### FOLLOW-002 – Prove image replacement on the next obs-mcp release

- Rationale: BL-007 proved the pull step but not that a newer `latest` replaces the host copy.
- Suggested owner: human
- Priority: low
- Related evidence: BL-007 evidence; REQ-011

### FOLLOW-003 – Correct the pre-deploy hook's registry message

- Rationale: The hook logs `bitbrat-dev` while images come from `bitbrat-local`; misleading during debugging.
- Suggested owner: llm
- Priority: low
- Related evidence: REQ-011 deploy output
