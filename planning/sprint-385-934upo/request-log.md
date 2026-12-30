# Request Log – sprint-385-934upo

## Request 1
**Timestamp**: 2026-12-30T01:57:26.119Z
**Prompt**: Start sprint
**Interpretation**: User initiated sprint via MCP start-sprint tool (unified worktree model)

**Details**:
- Title: Preserve Raw Event Properties on api-gateway Inject
- Goal: Events sent through the api-gateway inject mechanism (event.inject.v2) retain their raw event properties end to end, while gateway-owned security fields (ingress.principal, routing) stay under gateway control.
- Owner: castiron-cnavta
- Base: origin/main @ ee2c386fd56432ce33592aa1bf05a2578e09ddf5
- Other active sprints at start: sprint-380-b9gt37
- Depends on: none

**Actions**:
- Created git worktree: .worktrees/sprint-385-934upo/
- Created feature branch: feature/sprint-385-934upo-preserve-raw-event-properties- (from origin/main)
- Created planning directory in worktree: .worktrees/sprint-385-934upo/planning/sprint-385-934upo/
- Created sprint-manifest.yaml in worktree

**Artifacts** (all in worktree, on feature branch):
- .worktrees/sprint-385-934upo/planning/sprint-385-934upo/sprint-manifest.yaml
- .worktrees/sprint-385-934upo/planning/sprint-385-934upo/request-log.md

**Note**: This sprint uses the unified worktree model where ALL sprint work (code + planning artifacts)
happens in the worktree. After PR merge, planning artifacts will be in main repo at planning/sprint-385-934upo/

## REQ-001
**Timestamp**: 2026-12-29
**Prompt**: Start a new sprint. Events sent via the api-gateway's inject mechanism do not retain their raw event properties; fix that in this sprint.
**Interpretation**: Fix `event.inject.v2` so client properties survive, without weakening the Sprint 72 principal and routing protections.
**Decisions**:
- AGENTS.md S3 allows one active sprint; the sprint tool allows three. sprint-380 is still in planning. Started alongside it on the human's explicit request, as sprints 383 and 384 were.
**Outcome**: Reproduced two loss points (gateway rebuild, `event.send` nested schemas). Wrote execution-plan.md and the backlog. No code changed. Waiting for plan approval.

## REQ-002
**Timestamp**: 2026-12-29
**Prompt**: Familiarize yourself with the sprint's documentation and code; then: "I have updated the AGENTS.md for this sprint and commited the changes now."
**Interpretation**: Preparation only. The human committed the protocol update (`4a97b69e`) on the sprint branch. This is not plan approval.
**Outcome**: Code review confirmed both loss points; baseline 134 tests in 10 suites pass. Plan amended: protocol-file note, non-object event rejection, snapshot raw-payload and webhook metadata behavior. Manifest `touches` now lists `AGENTS.md`. No source code changed. Waiting for plan approval.

## REQ-003
**Timestamp**: 2026-12-29
**Prompt**: "Approved"
**Interpretation**: Approval of the amended execution plan and BL-001 to BL-004, including the protocol-file exception (this branch changes `AGENTS.md` while sprint-380 changes `architecture.yaml`).
**Outcome**: Execution started.

**BL-001**: `handleEventInject` now starts from the client's event and overrides `v`, `ingress.principal` and `routing`; non-object events are rejected. New suite `ingress-inject-raw-properties.test.ts`: 5 of 7 failed on the old code, all pass now (gateway suites: 82 passed; tsc and ESLint clean). Staged scope: gateway source and test, this sprint's planning directory.

**BL-002**: every object level of the `event.send` schema is now `passthrough()`. New suite `event-send-raw-properties.test.ts` runs through `ToolRouter.callTool`: 2 of 8 failed on the old schema (object and JSON-string retention), all pass now; six known-field rejections are unchanged (dev-mcp: 423 passed, 29 skipped as before; build and tsc clean). Staged scope: messaging tool and test, planning directory.

**BL-003**: field-ownership section in `api-gateway.md`; retention note, EventSub-style example and the new error in `dev-mcp-messaging.md`. Documentation only, no test run needed. Staged scope: both documents, planning directory.

**BL-004**: validation 5 of 5 passed; runtime check 12 of 12 passed with the build mounted and against an image built from this branch. agent-dev was attempted twice and could not run (details and deviations in `verification-report.md`); its context was destroyed. During the work, a Docker cleanup outside this session removed images and volumes, including `bitbrat-local_postgres-data`; reported to the human. `origin/main` has not moved past the base commit, so no rebase was needed. Staged scope: planning directory, `changelog.d/sprint-385-934upo.md`. Then one push of the feature branch; no PR (human owns it).
