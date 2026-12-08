# Retrospective – sprint-73-e6sq95

## Outcome Summary

Goal: let llm-bot connect to several tool-orchestrator namespace endpoints (`/mcp/<namespace>`), configured as a comma-delimited list in one environment variable, instead of only root `/mcp`.

Delivered: `TOOL_ORCHESTRATOR_NAMESPACES` in `McpClientProfile` (parallel per-namespace connections, fail-closed parsing, URL normalization, aggregate refresh); shared tool/resource/prompt ownership in `McpClientManager`; and, after an approved scope amendment, working and authenticated namespace endpoints in tool-orchestrator. Local validation 38/0, full jest 518 suites / 0 failed, staging E2E passed. Staging keeps the variable set (REQ-007). No accepted exceptions; no deferred items.

## Observations

### OBS-001 – The server side of the feature had never worked

- Type: surprise
- Evidence: REQ-004 log (staging probe), REQ-005, BL-012, commit `e7acce25`
- Observation: tool-orchestrator's `/mcp/*namespace` route (Sprint 68) called `handleMcpSseRequest`, which exists nowhere in `src`; on staging `/mcp/platform` and `/mcp/domain` answered 500. The route also lacked the `MCP_AUTH_TOKEN` check that root `/mcp` has. The plan's baseline (written from code reading) stated the endpoints worked.
- Interpretation: reading a route's registration is not evidence that it serves requests; the missing method was only visible by following the call or probing the endpoint.
- Impact: without the probe, the client work would have shipped and every namespace connection would have failed in production. Scope grew by one item (BL-012), approved in one question.

### OBS-002 – Overlap between namespaces is the normal case

- Type: worked
- Evidence: REQ-003 review; BL-003; staging `grockle` in `domain` and `creative/image`
- Observation: the plan review found that tools carry several namespaces and that every namespace endpoint also serves all resources and prompts. Shared ownership was designed for tools, resources and prompts before coding. On staging one tool was served by two configured namespaces and was registered once.
- Interpretation: checking the plan against the code before approval caught a correctness gap that tests written from the original plan would not have covered.
- Impact: no rework after implementation.

### OBS-003 – Real-SDK probing settled a plan assumption cheaply

- Type: worked
- Evidence: REQ-004 log (SDK check), BL-006
- Observation: the plan assumed an empty namespace answers `tools/list` with `-32601`. A throwaway test with the real SDK showed `{"tools":[]}`.
- Interpretation: one minute with the real library replaced a speculative code path with a fallback.
- Impact: simpler D9 behavior; AC 6a verified with the real SDK.

### OBS-004 – A new test was timing-dependent

- Type: failure
- Evidence: BL-009, commit `95de5458`
- Observation: `mcp-client-profile-retry.test.ts` passed in isolation and in the first full run, then failed once in a full rerun: a 100 ms scheduled reconnect had already set status `connecting` when the test asserted `error`.
- Interpretation: asserting an instantaneous status next to a short real timer is racy under load.
- Impact: found before handoff by rerunning the full suite for evidence; fixed by asserting the outcome (never connected, retried) instead of the instant state.

### OBS-005 – Staging deploy ran without incident using the Sprint 72 safeguards

- Type: worked
- Evidence: REQ-006, `evidence/bl-010-staging-e2e.md`
- Observation: wrappers tested first, background deploy with a 120 s stall watchdog; one stall alert during the image `npm ci`, checked immediately, deploy finished 19/0 in about 12 minutes.
- Interpretation: the watchdog produced an alert that required a quick check but no action.
- Impact: no outage.

### OBS-006 – Staging namespaces are origin-Bit names

- Type: surprise
- Evidence: REQ-004 log (read-only `platform_tool_registry` query)
- Observation: staging tools carry namespaces such as `utility` and `image-gen-mcp` (origin Bit), not the `platform/...` hierarchy that `assignNamespaces` produces for name patterns; only one tool sits under `domain`.
- Interpretation: namespace values on a live system have to be read from the registry, not inferred from code.
- Impact: the E2E used namespaces that exist; documentation examples (`platform,domain/creative`) are syntactically right but would match little on staging.

## Partnership Review

### PART-001 – Plan consistency review before approval

- Human contribution: asked for the planning documents to be checked for a clear, consistent plan before approving.
- LLM contribution: verified plan claims against code, found four gaps (shared resources/prompts, empty namespaces, nested `/mcp`, untestable retry criterion) and revised the plan to rev. 2.
- Handoff quality: effective
- Improvement: include one live probe of each external dependency the plan relies on (here: the namespace endpoint) in the planning review, not only code reading.

### PART-002 – Scope amendment for the orchestrator fix

- Human contribution: chose to add the orchestrator fix to the sprint when presented with the finding and three options.
- LLM contribution: stopped at the scope boundary, gathered evidence (staging probe, code search), proposed a bounded fix with an estimate, then recorded the amendment in plan, backlog and log.
- Handoff quality: effective
- Improvement: none needed.

### PART-003 – Staging writes gated by explicit confirmation

- Human contribution: approved the exact staging steps and decided to keep the variable set.
- LLM contribution: did all read-only preparation first, asked once with the full write list, ran the deploy with safeguards, and asked the keep/revert question with the consequence stated.
- Handoff quality: effective
- Improvement: none needed.

## Follow-up Candidates

### FOLLOW-001 – Remove or fix the unreachable explicit POST /mcp route in tool-orchestrator

- Rationale: the base class registers `/mcp` first, so the orchestrator's own `/mcp` route never runs; it is dead code that suggests a behavior that does not exist.
- Suggested owner: llm
- Priority: low
- Related evidence: BL-012, `src/apps/tool-orchestrator-service.ts` `setupNamespaceMcpRoutes`

### FOLLOW-002 – Consider a tool cap or count alarm on namespace endpoints

- Rationale: namespace endpoints have no cap; a broad namespace list can register more tools than the LLM provider handles well. Root `/mcp` on staging already lists 288 tools.
- Suggested owner: human
- Priority: medium
- Related evidence: execution-plan §12 risk row; `bit.mcp_client.namespaces_connected` `totalTools`

### FOLLOW-003 – Align namespace assignment with the documented hierarchy

- Rationale: staging tools are namespaced by origin Bit, not by the `platform/...`/`domain/...` hierarchy the docs and code examples describe, which makes namespace selection less meaningful.
- Suggested owner: human
- Priority: medium
- Related evidence: OBS-006; `tool-registry.ts` `assignNamespaces`

### FOLLOW-004 – Log argument keys on the namespace execution path

- Rationale: the root path logs `toolArgsKeys`; the namespace path logs only `hasArgs`, which is weaker evidence when debugging argument loss (the Sprint 71 failure mode).
- Suggested owner: llm
- Priority: low
- Related evidence: BL-010 evidence, `executeToolById`
