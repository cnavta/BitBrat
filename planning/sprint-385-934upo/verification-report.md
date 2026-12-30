# Deliverable Verification – sprint-385-934upo

## Completed

- [x] BL-001: the gateway keeps all client properties on `event.inject.v2` (`e28eaac9`). 5 of 7 new tests failed on the old code; all pass.
- [x] BL-002: `event.send` keeps nested raw properties (`aa6f1401`). 2 of 8 new tests failed on the old schema; all pass.
- [x] BL-003: field ownership documented (`b543ec01`).
- [x] BL-004: validation, runtime check and handoff documents.

## Validation

`validate_deliverable.sh`: 5 passed, 0 failed (build, config validate, ESLint, Jest, runtime check).

- Jest: 591 suites and 7118 tests passed; 38 suites and 317 tests skipped, 42 todo. This sprint skipped none.
- ESLint: 4 `no-case-declarations` errors that are already on main and were accepted in sprint-384 (`src/services/utility/scope-resolver.ts:167`, `tools/brat/src/test-migration.ts:177,182,206`); none in files changed here.
- Runtime (`evidence/runtime-check.sh`): the real `event.send` tool injects an EventSub-style event into containerized api-gateway, event-router, auth and persistence with NATS and PostgreSQL. For object and JSON-string input, the ingress event equals the sent event except for the gateway-owned fields; the initial snapshot, both downstream events and PostgreSQL keep the raw properties.
- The same check passed against an image built from this branch with nothing mounted, and failed 8 of 12 checks against an image with the old code, so it does detect the defect.

## Partial

- None.

## Deferred or Cancelled

- None.

## Deviations

- **Runtime check not run in an agent-dev context.** Two attempts failed for reasons outside this change: Docker's disk was full, then the service build tried to pull the local-only `bitbrat-base` image. The plan's fallback, the local stack, was not used because it builds through the same orchestrator. The services ran in standalone containers instead.
- Staging was not touched.
- `npm ci` was not run; dependencies resolve from the main checkout's `node_modules`. `validate_deliverable.sh --install` runs it.
- `AGENTS.md` was changed on this branch by the human (`4a97b69e`); the exception to the protocol-file rule was approved with the plan (REQ-003).

## Backlog Reconciliation

- BL-001 to BL-004 are `done` with evidence. No item is blocked, deferred or cancelled.
