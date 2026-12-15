# BL-003 validate_deliverable.sh

- File: `planning/sprint-75-nblegy/validate_deliverable.sh` (executable). Options `--install`, `--quick`; unknown option exits 2.
- Steps: root build; `brat config validate`; ESLint compared with the four accepted baseline errors of BL-001; full Jest; web build, tests and lint when `web/admin-ui` exists (skipped now, added to the run by BL-020).
- Baseline run on 2026-12-11: `4 passed, 0 failed`, exit 0. Build and config validate pass; ESLint "4 accepted baseline error(s), 0 unexpected"; Jest 536 suites passed, 38 skipped; 5989 tests passed. Identical to `bl-001-baseline.md`.
- Failure path: with a temporary file `src/zz-bl003-tmp.ts` that has a `no-case-declarations` error, the script printed `unexpected ESLint errors: src/zz-bl003-tmp.ts:4 ...`, `FAIL ESLint (root)`, and exited 1. The file and its compiled output were removed afterwards.
- Header states that the runtime and health-check steps of AGENTS.md §2.6 are staging checks (BL-019, BL-037, BL-042), that the script makes no deployment and no staging access, and lists the accepted baseline.
