# BL-040 – Final Validation Run

| Run | Head | Command | Result |
|---|---|---|---|
| Pre-run 1 (2026-12-14 ~22:50 UTC) | `23feb877` | `validate_deliverable.sh --install` | **9 passed, 0 failed**, exit 0. Jest: 581 suites passed (38 skipped), 7026 tests passed, 317 skipped, 42 todo. ESLint: the 4 accepted baseline errors, 0 unexpected. Tree clean |
| Pre-run 2 | `dc23ebc1` (+1 test) | `validate_deliverable.sh` | 6 passed, **1 failed**: full Jest, 1 test in `src/services/oauth/routes.test.ts` (7026 passed). The script deleted its log on exit, so the failing test and its error line were **not captured** |
| Check | `dc23ebc1` | `npx jest --forceExit src/services/oauth/routes.test.ts` ×3 | 9/9 passed each time |
| Full Jest 3 | `dc23ebc1` | `npx jest` (log kept) | 581 suites passed, **7027 passed**, 0 failed, exit 0 |

Assessment: `oauth/routes.test.ts` (generic OAuth routes; last changed in BL-030 by this sprint) failed once in three full runs and never alone. Cause **not established**. It is the second single, uncaptured full-run failure this sprint (the first was after the CompositionRegistry fix, name not captured). Not put down as a flake: if the final run shows it, it is quoted and put to the human.

Script change: on a Jest failure, `validate_deliverable.sh` now prints each failing test's error block (Jest's "● Console" blocks are filtered out) before deleting its log. The filter was checked on a sample log.

Baseline comparison (BL-001) is done on the final run.

## Final run (REQ-033, 2026-12-15 ~14:25 UTC)

| Head | Command | Result |
|---|---|---|
| `6bb14f50` | `validate_deliverable.sh --install` | **9 passed, 0 failed**, exit 0 |

| Check | Result |
|---|---|
| `npm ci` (root, web/admin-ui) | PASS |
| root build | PASS |
| `brat config validate` | PASS |
| ESLint | PASS: the 4 accepted baseline errors, 0 unexpected |
| full Jest | PASS: 581 suites passed (38 skipped, 619 total); 7027 passed, 317 skipped, 42 todo (7386 total) |
| web build, tests, lint | PASS |

The `oauth/routes.test.ts` failure did not recur. Its cause is still not established and is listed as a follow-up in the retro.

Commits after `6bb14f50` change only `planning/` files: evidence, backlog, request log and report. No code, test or config changed. Any later commit is checked with `git diff --stat 6bb14f50 HEAD -- . ':!planning'` before the push.

### Compared with the BL-001 baseline

| | BL-001 | Final | Change |
|---|---|---|---|
| Test suites passed | 536 | 581 | +45 |
| Tests passed | 5989 | 7027 | +1038 |
| Skipped | 316 | 317 | +1 |
| Todo | 42 | 42 | 0 |
| Failed | 0 | 0 | 0 |
| ESLint | 4 baseline errors | 4 baseline errors | 0 |
