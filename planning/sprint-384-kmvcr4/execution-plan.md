# Execution Plan – sprint-384-kmvcr4

**Status**: awaiting human approval | **Base**: `50613c68` (Release 0.58.0) | **Requests**: REQ-001 to REQ-007

## Objective

Make `composition.register` work on Postgres, bring back `agent.sendProgressUpdate` with real delivery, and fix the P1 and P2 bugs deferred by recent sprints.

## Scope

### In scope (15 items)

| Order | Item | Outcome |
|---|---|---|
| 1 | BL-001 (P0) | Compositions can be registered, read back by version, run and deleted correctly |
| 2 | BL-022 (P1) | The base Bit class passes the caller's details to handlers |
| 3 | BL-023 (P1) | image-gen-mcp handles real caller identities |
| 4 | BL-024 (P1) | utility delivers `agent.sendProgressUpdate` |
| 5 | BL-025 (P1) | `chat/progress` namespace |
| 6 | BL-026 (P1) | Stub removed; docs and examples corrected |
| 7 | BL-027 (P1) | Progress tool proven on staging |
| 8 | BL-002 (P1) | Tools in `unassigned/*` cannot be executed by anyone |
| 9 | BL-003 (P1) | A deploy fails when a container exits after start |
| 10 | BL-004 (P1) | A namespace sync tells connected clients about the change |
| 11 | BL-005 (P1) | Context deploys use the right secure directory |
| 12 | BL-006 (P1) | agent-dev provisioning leaves the repository's `.env.brat` alone |
| 13 | BL-007 (P2) | `image.generate_with_notes` uses the caller's notes |
| 14 | BL-008 (P2) | Host ports stay stable on `--all` deploys |
| 15 | BL-009 (P2) | Intermittent OAuth test failure explained or fixed |

Code for all items comes first where possible, and staging checks are grouped into one rollout (see Deployment Approach). BL-027 therefore closes later than its position suggests.

### Out of scope

- BL-012 (deferred, REQ-005), and the other P3 items: BL-010, BL-011, BL-013 to BL-021.
- Per-caller namespace rules (BL-002 covers only `unassigned/*`).
- Pausing llm-bot's automatic progress messages after an explicit update.
- Version changes, releases and pull requests.

## Approach for the Items With Design Choices

| Item | Approach |
|---|---|
| BL-001 | The store saves the raw definition and maps database columns to the registry's field names. `{name, version}` queries use both fields. Tests run the store's real SQL branches, because the current in-memory test store hides the version bug. The hand-inserted `image.generate_with_notes:1` row must still load. |
| BL-022 | One shared function reads `ctx.mcpReq._meta` first, then HTTP headers, for tools, resources and prompts. |
| BL-024 | As in `progress-update-tool-recommendation.md` §5. |
| BL-002 | The check goes in `ToolGateway.execute`, which the REST endpoint and composition steps also use. |
| BL-003 | After `up`, wait briefly, then inspect each deployed container. Exited or unhealthy counts as failed. |
| BL-004 | Publish the existing tool-updated event, only for rows the sync actually rewrote. |
| BL-007 | Compositions cannot read the caller today: the runner passes an empty `context`. The runner will expose the caller's user ID there. The reply from `state.get` is keyed by the notes key, so the YAML also needs a way to read a key that varies by user. I will choose the smallest change that does this and record it. |
| BL-008 | The keep-current-port logic exists but runs only for single-service deploys. Apply it to `--all` too. |
| BL-009 | Repeat the suite under full-run conditions. If the cause is not found, record that, as the acceptance criteria allow. |

## Deliverables

- Code and tests for the items above.
- `architecture.yaml`: the `chat/progress` namespace and utility's produced topic.
- Updated documentation, composition examples and `changelog.d/sprint-384-kmvcr4.md`.
- `validate_deliverable.sh`, `verification-report.md`, `retro.md`, `key-learnings.md`.

## Acceptance Criteria

Each item's criteria are in `backlog.yaml`. For the sprint as a whole:

- A new composition is registered, listed, called and deleted on staging without SQL or a restart.
- A progress update appears in the user's channel before the final answer.
- `validate_deliverable.sh` passes.

## Testing and Validation Strategy

- Each bug fix gets a test that fails on the base code.
- Compositions are proven by calling them through `/mcp/<namespace>` (sprint-381 LEARN-002).
- `validate_deliverable.sh` runs the build, config validation, ESLint, outcome checks and full Jest. Independent checks run in parallel.
- Baseline before any change: see `request-log.md`, REQ-007.

## Deployment Approach

Staging (Docker Compose over SSH) is the runtime target, by standing human direction; agent-dev is not used. Service definitions come from `architecture.yaml`. **I will ask for confirmation before the first staging write.** Expected writes:

| Write | Why | Safeguard |
|---|---|---|
| Back up `compositions` and `platform_tool_registry` | Allows rollback | Backup tables, row counts checked |
| Deploy tool-orchestrator, utility and image-gen-mcp | Code changes | Dry run first; container state checked afterwards |
| Add `chat/progress` to llm-bot's namespaces (git-ignored overlay) and redeploy llm-bot | Makes the tool visible to the LLM | Copy of the overlay kept |
| Register, call and delete a test composition | BL-001 | Uses its own name |
| Register the new `image.generate_with_notes` version | BL-007 | Version 1 stays in place |

BL-003, BL-005, BL-006 and BL-008 change the deploy tool itself. Those are proven by tests and a dry run, then observed during the deploys above.

## Completion Handoff and PR Policy

- Push behavior: one push of the verified branch at handoff, after rebasing onto the latest `origin/main`.
- PR desired: yes. The human creates it; the LLM does not.

## Release Decision

- Release guidance defined: no. Any release is the human's.

## Dependencies

- Staging host, a valid gcloud login for deploys, and the git-ignored staging files in this worktree.
- No `dependsOn`: sprint-382 is already in the base.

## Concurrent Sprints

| Sprint | State | Overlap |
|---|---|---|
| sprint-380-b9gt37 | planning | **Hot file `architecture.yaml`**: an uncommitted edit to `toolNamespaces` |
| sprint-383-04iv4m | planning | None; planning files only |

- This sprint changes the protocol file `architecture.yaml` (approved in REQ-007). `AGENTS.md` is also changed on this branch, by the human's commit `f4ceb848`.
- Only one active sprint may change protocol files. sprint-380's edit is already covered by Release 0.58.0 and should be dropped there. This sprint does not touch sprint-380's worktree (S3b), so that step belongs to the human or a sprint-380 session.
- The main checkout has a similar uncommitted `architecture.yaml` edit, also left alone.

## Risks

| Risk | Handling |
|---|---|
| The base class change reaches every Bit | Handler review found one affected Bit, image-gen-mcp; full Jest run; other Bits pick it up at their next deploy |
| BL-002 blocks a tool something relies on | Before deploying, list reflexes and compositions on staging that use `unassigned/*` tools and report them |
| The LLM overuses progress updates | Limit of 3 per request; clear tool description |
| BL-003 fails deploys that used to pass | That is the intent; the message names the container and its last log lines |

## Definition of Done

The project-wide Definition of Done in `AGENTS.md` §3, with no overrides.
