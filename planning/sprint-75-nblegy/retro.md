# Retrospective: sprint-75-nblegy

## Outcome Summary

**Goal:** the first phase of a tool management UI and toolset that serves humans (web UI) and LLMs (MCP tools) from one API.

**Delivered:**
- The `admin-ui` Bit with the tool workbench (catalog, comparison, inspector, "why absent").
- Four dev MCP tools that return the same results as the API.
- Registry identity in `_meta` on every tool tool-orchestrator advertises.
- The P2 items: root order, namespace normalisation with migration 036, own-tool rows, and operator OAuth sign-in.

**State:**
- All backlog items are done except BL-041, which closes with the push.
- Final validation passed 9 of 9 checks (7027 Jest tests passed, 0 failed).
- Staging runs the final code.

**Accepted exceptions:**
- Discord sign-in was skipped (the human's decision, REQ-034).
- AC-3, AC-6, AC-7 and the 403 part of AC-14 are shown by tests only.
- OAuth on staging needs a manual host change at the provider redirect (D-23).

## Observations

### OBS-001 – Identity Assertions Made the Comparison Exact on Staging

- Type: worked
- Evidence: BL-010, BL-038 (`evidence/bl-038-staging-acceptance.md`), BL-037 tools/list probe
- Observation: after the deploy, 289 of 289 root tools and every namespace tool carried `_meta["bitbrat.ai/registry"]`. The comparison had 0 indeterminate and 0 unresolved rows.
- Interpretation: asserting identity at the source removed the need to parse names. As a side effect, the "unasserted name" path (AC-6) cannot be seen on staging.
- Impact: AC-6 could only be shown by tests (D-27).

### OBS-002 – The Shared Logger Masked a Non-Secret Startup Field

- Type: surprise
- Evidence: REQ-030, commit dc23ebc1, `src/common/logging.ts` (`SENSITIVE_KEY`)
- Observation: admin-ui's startup log showed `oauthSignIn: "***"`. The logger masks any key that matches `/(key|token|secret|password|authorization|cookie|auth)/i`. The field was renamed `providerSignIn`, and a test now checks that the redacted settings view passes through `redactSecrets` unchanged.
- Interpretation: field names that contain "auth" or "key" are hidden from operators even when the value is a boolean. A similar masked key (`"key":"pu***sher"`) already appears in base-server logs.
- Impact: one wasted diagnosis round on staging before the cause was seen.

### OBS-003 – Composition Rows on Postgres Had No Compiled Form

- Type: failure
- Evidence: REQ-018 to REQ-020, `evidence/bl-019-api-walk.md`, D-25
- Observation: AC-9 first failed on staging because `CompositionRegistry.get()` returned `latest.compiled`, and the Postgres `compositions` table has no `compiled` column. Re-registering `grockle` (asked for in REQ-018) would not have fixed it. The fix compiles the stored `definition` when no compiled form exists.
- Interpretation: reading the code before the requested data repair found a shared-code defect that affected every composition row.
- Impact: a change in shared code outside the TA's scope, approved and tested (5 tests, 2 mutants).

### OBS-004 – A Documentation Claim Was Inferred Instead of Observed

- Type: failure
- Evidence: REQ-029, commit 23feb877, correction section in `evidence/bl-032-docs.md`
- Observation: the first tool workbench guide said `grockle` was "Only on A". That was inferred from summary counts. The live page and the BL-023 evidence showed "Same". The section was rewritten from observed facts.
- Interpretation: worked examples in guides need the same evidence standard as backlog claims.
- Impact: caught before handoff by the BL-025 browser walk.

### OBS-005 – admin-ui's Host Port Moves on Full Deploys

- Type: friction
- Evidence: REQ-020, REQ-030, D-22, `tools/brat/src/orchestration/docker/port-manager.ts`
- Observation: `--all` deploys count admin-ui's own running port as used, so admin-ui alternates between 3027 and 3028. Single-service deploys keep the current port. Each move breaks `ADMIN_UI_PUBLIC_URL` and the `OPERATOR_LOGIN_CLIENTS` hand-back URL until the overlay is edited.
- Interpretation: PortManager has no stable port for a service that must be named in another service's settings.
- Impact: one extra overlay edit and redeploy before sign-in worked.

### OBS-006 – A One-Off Jest Failure Was Lost Because the Script Deleted Its Log

- Type: failure
- Evidence: REQ-030, `evidence/bl-040-validation.md`, commit 9e713abb
- Observation: one validation run had 1 failing test in `src/services/oauth/routes.test.ts`. The script's exit trap removed the log, so the error was not captured. The test passed 3 of 3 times alone and in two later full runs, including the final run.
- Interpretation: the cause is unknown. Two single, uncaptured full-run failures happened in this sprint.
- Impact: the script now prints failing test blocks before it cleans up.

### OBS-007 – The Dev MCP Token Is Not an api_tokens Row

- Type: friction
- Evidence: BL-042 (`evidence/bl-042-staging-deploy.md`), REQ-012, REQ-017
- Observation: the `.mcp.json` token is rejected by admin-ui (`auth.token_not_found`), and `tool-args-check.js` had no token in the worktree. A dedicated `api_tokens` row with only `tool:inspect` and a 7-day expiry was created with approval for the checks.
- Interpretation: chat checks and API checks use different credential systems.
- Impact: the tool-argument check ran through `message.send` and a log read instead of the script.

### OBS-008 – OAuth Sign-in Worked With a Localhost Redirect and a Manual Host Change

- Type: worked
- Evidence: REQ-031, REQ-032, REQ-034, `evidence/bl-039-oauth-sign-in.md`, D-23
- Observation: Twitch accepted only the `http://localhost:3001/oauth/login/twitch/callback` redirect. After the operator changed the host to `staging.bitbrat.lan`, the flow finished for an operator and showed the no-access page for a non-operator. Neither sign-in wrote a bot token record.
- Interpretation: keeping the sign-in routes separate from the bot token routes (D-12) held in practice.
- Impact: sign-in is proven, but staging needs HTTPS or a proxy for a smooth flow.

### OBS-009 – Headless Chrome Refused Clipboard Access, Which Exercised the Fallback

- Type: worked
- Evidence: REQ-029, `evidence/bl-025-share-and-keyboard.md`
- Observation: in the staging walk, "Copy link" and "Copy for agent" could not use the clipboard. The page showed the text in a "Copy this text" box with a status message, as designed.
- Interpretation: the fallback path was seen live, not just in tests.
- Impact: none negative.

### OBS-010 – Debug-Level Evidence Is Invisible on Staging

- Type: friction
- Evidence: BL-037, BL-042
- Observation: the `toolArgsKeys` line that `tool-args-check.js --verify-logs` looks for is logged at debug level and is absent at staging's log level. `tool.invocation` `inputPreview` was used instead.
- Interpretation: the check's documented evidence line does not exist at the default staging level.
- Impact: the script's own `--verify-logs` path would report "no arguments logged" on staging.

## Partnership Review

### PART-001 – Staging Writes Were Confirmed One at a Time

- Human contribution: approved each staging write (migration 036, token grants, the check token, chat checks), did the deploys, and added the secrets themself.
- LLM contribution: named each write and its target before asking, used read-only psql and logs for everything else, and never read the secure files.
- Handoff quality: effective
- Improvement: list the expected staging writes for the closing phase in one message, so they can be approved together.

### PART-002 – The Redirect URL Question Clarified the OAuth Setup

- Human contribution: asked which redirect URL admin-ui assembles (REQ-031), then registered it and signed in.
- LLM contribution: traced the three URLs in the flow from code and overlay, and said which one the provider must have registered.
- Handoff quality: effective
- Improvement: put that three-URL table in the human setup item (BL-033) from the start.

### PART-003 – Overlay Keys Stayed Commented Across a Redeploy

- Human contribution: added `OPERATOR_LOGIN_SECRET` and redeployed (REQ-030).
- LLM contribution: had left the sign-in keys commented in the untracked staging overlay until the secret existed, and had not said so in the hand-off.
- Handoff quality: mixed
- Improvement: when a human step unlocks settings the LLM prepared, the LLM uncomments them, or lists them as part of the same step.

### PART-004 – The Human Walked the Steps Only a Person Can Do

- Human contribution: the shareUrl in their own browser (AC-11), and the operator and non-operator sign-ins (AC-13); chose to skip Discord.
- LLM contribution: did every check it could do itself, then asked only for those steps, each with its expected result.
- Handoff quality: effective
- Improvement: none.

## Follow-up Candidates

### FOLLOW-001 – Stable Host Port for admin-ui on --all Deploys

- Rationale: the port moves between 3027 and 3028, which breaks the public URL and the OAuth hand-back until the overlay is edited (OBS-005).
- Suggested owner: llm
- Priority: medium
- Related evidence: D-22, `tools/brat/src/orchestration/docker/port-manager.ts`

### FOLLOW-002 – HTTPS or a Proxy for Staging OAuth

- Rationale: removes the manual host change (D-23) and allows a staging redirect URI.
- Suggested owner: human
- Priority: medium
- Related evidence: OBS-008, BL-033

### FOLLOW-003 – Find the Cause of the Intermittent oauth routes Test Failure

- Rationale: a failure with an unknown cause happened once in several full runs (OBS-006).
- Suggested owner: llm
- Priority: medium
- Related evidence: `evidence/bl-040-validation.md`, `src/services/oauth/routes.test.ts`

### FOLLOW-004 – admin-ui Control-Plane Tools Missing From the Registry (F1)

- Rationale: every other Bit has its 11 `bit.*` rows in `platform_tool_registry`; admin-ui has 0. The cause was not established.
- Suggested owner: llm
- Priority: low
- Related evidence: R7 observation in `evidence/bl-042-staging-deploy.md`

### FOLLOW-005 – Logger Masks Non-Secret Keys by Name

- Rationale: keys containing "auth" or "key" are masked even for booleans and identifiers (`"key":"pu***sher"`), which hides diagnostic data (OBS-002).
- Suggested owner: llm
- Priority: low
- Related evidence: `src/common/logging.ts`, dc23ebc1

### FOLLOW-006 – Fix the 8 Broken Documentation Links That Predate This Sprint

- Rationale: links in tool-orchestrator.md, environment-variables.md, secrets-catalog.md and CLAUDE.md point to missing files. All of them were broken before this sprint.
- Suggested owner: llm
- Priority: low
- Related evidence: `evidence/bl-032-docs.md`, `evidence/bl-032-doccheck.py`

### FOLLOW-007 – Make tool-args-check Work on Staging

- Rationale: the script needs a token outside `.mcp.json` and looks for a debug-level line staging does not log (OBS-007, OBS-010).
- Suggested owner: llm
- Priority: low
- Related evidence: `tools/staging-check/tool-args-check.js`, BL-037

### FOLLOW-008 – grockle Health Record Shows 188 Consecutive Failures

- Rationale: the registry marks `grockle` unhealthy with "No invocations found". This is unrelated to the sprint but misleading in the inspector.
- Suggested owner: llm
- Priority: low
- Related evidence: `evidence/bl-038-staging-acceptance.md`

### FOLLOW-009 – Discord Operator Sign-in

- Rationale: configured but not registered with Discord or walked.
- Suggested owner: human
- Priority: low
- Related evidence: BL-033, BL-039, REQ-034

### FOLLOW-010 – Remove or Let Expire the Check Token Row

- Rationale: the `sprint-75-check` row (`1cbffb64…`, `tool:inspect`) expires 2026-12-21.
- Suggested owner: human
- Priority: low
- Related evidence: D-24, REQ-017
