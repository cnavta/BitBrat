# Verification Report: Sprint 75 (sprint-75-nblegy)

**Sprint:** Tool Management UI & Toolset, Phase 1 (the tool workbench)
**Branch:** `feature/sprint-75-nblegy-sprint-75-tool-management-ui-t`
**Base:** `42646efd`
**Final code head:** `6bb14f50`. Later commits change only `planning/`.
**Date:** 2026-12-15 (REQ-034)

## Summary

**Delivered:**
- A generic `admin-ui` Bit (module `tools`) with a read-only HTTP API and a React web application. It offers the registry catalog, a comparison of what two MCP configurations actually advertise, an inspector (schemas, composition definitions, access requirements) and "why absent" explanations.
- Four dev MCP tools (`tools.catalog`, `tools.compare`, `tools.inspect`, `tools.explain`) that return the same results as the API, each with a `shareUrl`.
- tool-orchestrator now asserts registry identity in `_meta` on every advertised tool. It also adds an explanation read, a new root order, namespace normalisation (migration 036) and registry rows for its own tools.
- Operator sign-in through oauth-flow (Twitch on staging), with a stateless session and a permission resolver.

**Validation (BL-040):**
- `validate_deliverable.sh --install` on `6bb14f50` passed 9 checks with 0 failures.
- Jest: 7027 tests passed and 0 failed. That is 1038 more passing tests than the BL-001 baseline.
- ESLint: only the 4 accepted baseline errors. The web build, web tests and web lint all passed.

**Staging:**
- Runs the final code (BL-037).
- AC-1, 2, 4, 5, 8, 9, 10, 11, 12 and 13 and the 401 part of AC-14 were shown live.
- AC-3, AC-6, AC-7 and the 403 part of AC-14 are shown by tests only (TA D-27, plan P-7).

**Backlog:** all 41 items are done. BL-041, this report, completes at the push.

## Acceptance Criteria

| AC | Requirement (short) | Shown by | Where |
|---|---|---|---|
| AC-1 | ID or name search lists matching records | staging API and browser, tests | BL-019, BL-022, BL-015 |
| AC-2 | Advertised-name search opens the asserted registry record | staging API and browser, tests | BL-019, BL-022 |
| AC-3 | "Catalog unavailable" / "No tools match" | "No tools match" live; "Catalog unavailable" by tests (P-7: would need a stopped staging container) | BL-019, BL-022 |
| AC-4 | root vs `consumer:llm-bot`: endpoints with capture time and state, rows by class | staging on the final head: 289 rows, same 38 / onlyA 251; the spelling and onlyB classes don't occur in the data and are tested | BL-038, BL-019, BL-016, BL-023 |
| AC-5 | A tool on two endpoints of one side is one row | staging (`grockle` on root, ns:domain, ns:creative/image) | BL-019, BL-023 |
| AC-6 | An unasserted name is its own row | **tests only**: staging has no unasserted name (289 of 289 carry `_meta`) | BL-005, BL-016, D-27 |
| AC-7 | A failing endpoint keeps the other captures, shows Retry, and no row on that side is marked absent | **tests only** (P-7) | BL-016, BL-023 |
| AC-8 | Refresh keeps selections, filters and the selection | staging browser | BL-023 |
| AC-9 | `grockle`: steps, condition, calls resolved, bindings, declared | staging on the final head, after the CompositionRegistry fix (D-25) | BL-038, BL-019 |
| AC-10 | Access requirements with the fixed note; "Not recorded" output schema | staging API and browser | BL-019, BL-024 |
| AC-11 | A shared link opened by another authorized person shows the same inquiry with new capture times | staging: the link came from the agent's dev MCP result and the human opened it in their own browser (15:43:12Z) | BL-038, BL-025 |
| AC-12 | Dev MCP compare and inspect equal the API, with a `shareUrl` | staging on the final head: rows, summary, sides and inspection equal | BL-038, BL-026 |
| AC-13 | No-access page; "selection no longer exists" | staging: a non-operator Twitch account saw the no-access page (human-reported; only `/session` was called). "No longer present" by tests | BL-039, BL-025 |
| AC-14 | 401 without credentials; 403 without the permission | 401 on staging (all five routes). **403 by tests only** (D-27): no staging principal lacks `tool:inspect` and reaches the API, because the web app shows the no-access page before any tool call | BL-019, BL-013, BL-039 |

## Backlog Reconciliation

Every item below has evidence files under `evidence/`. BL-033 has no file; its evidence is the human's statements in REQ-032 and REQ-034.

| Item | Status | Evidence | Notes |
|---|---|---|---|
| BL-001 | done | bl-001-baseline.md | base 42646efd |
| BL-002 | done | bl-002-verify.md | every VERIFY marker; see below |
| BL-003 | done | bl-003-validation-script.md | script now prints failing Jest blocks (REQ-030) |
| BL-004 to BL-011 | done | bl-004 … bl-011 | contracts, compare, signed token, characterisation, builder, serving paths, `_meta`, explain |
| BL-012 to BL-018 | done | bl-012 … bl-018 | admin-ui Bit, auth, observer, routes |
| BL-019 | done | bl-019-api-walk.md | file name differs (D-26) |
| BL-020 to BL-025 | done | bl-020 … bl-025 | web application |
| BL-026 | done | bl-026-agent-tools.md | D-29, D-30, D-31 |
| BL-027 to BL-031 (P2) | done | bl-027 … bl-031 | none deferred |
| BL-032 | done | bl-032-docs.md | dated correction to the guide (REQ-029) |
| BL-033 | done | request log REQ-032, REQ-034 | Twitch localhost URI (D-23); **Discord skipped by the human** |
| BL-034, BL-035 | done | bl-034-…, bl-039-… | port not pinned (D-22) |
| BL-036 | done | bl-036-migration.md | migration 036 applied with approval |
| BL-037 | done | bl-037-staging-deploy.md | no further deploy needed |
| BL-038 | done | bl-038-staging-acceptance.md | |
| BL-039 | done | bl-039-oauth-sign-in.md | Discord skipped; no bot token written |
| BL-040 | done | bl-040-validation.md | |
| BL-041 | in progress | this file, retro.md, key-learnings.md | push after the human confirms |
| BL-042 | done | bl-042-staging-deploy.md | |

There are no blocked, deferred or cancelled items.

## Partial

- **Discord sign-in:** configured (`loginProviders` includes discord) but not registered with Discord and not walked. The human chose to skip it (REQ-034). Tests cover it (BL-030, BL-031).
- **OAuth on staging needs a manual step (D-23):** the provider redirect is `http://localhost:3001/...`, and the operator changes the host to `staging.bitbrat.lan` after Twitch redirects. It works, but it is not a smooth sign-in.
- **`tool-args-check.js --verify-logs` has not run as a script:** the worktree has no dev MCP token for it. The same check was done through dev MCP `message.send` plus a log read, using `inputPreview` instead of the debug-level `toolArgsKeys` line (BL-037, BL-042).

## Deferred

None. No P2 item was deferred.

## Deviations From the Plan

TA §13 records them with reasons. D-1 to D-19 are the approved design decisions; deviations found during the sprint:

| ID | Short |
|---|---|
| D-20 | Base class option to skip its own `GET /` |
| D-21 | `web` added to the staging sync; `.dockerignore` excludes nested `node_modules`/`dist` |
| D-22 | admin-ui staging port not pinned; it moves between 3027 and 3028 on `--all` deploys |
| D-23 | Manual redirect host change for OAuth on staging |
| D-24 | `tool:inspect` granted on four token rows plus a new check row (expires 2026-12-21) |
| D-25 | `CompositionRegistry` fix in shared code (outside the TA's scope) |
| D-26 | Evidence file name for BL-019 |
| D-27 | AC-6 and AC-14 403 shown by tests only |
| D-28 | Client-side wrong-environment page with a link to the current environment |
| D-29 | `totalRows` counted after `differencesOnly` |
| D-30 | Which page a `shareUrl` opens |
| D-31 | Compose service name guard in `discoverServicePort` |

Other changes from the plan:
- The grockle re-registration asked for in REQ-018 was not done, because the fix in D-25 made it unnecessary.
- A one-off change to the logger key `oauthSignIn`, renamed `providerSignIn` so the shared logger no longer masks it (dc23ebc1).

## Architecture VERIFY Markers (BL-002)

| # | Marker | Outcome |
|---|---|---|
| 1 | `importFromBit` has no production caller | Confirmed |
| 2 | `/_debug/mcp` shape | Confirmed live |
| 3 | Unreachable `POST /mcp` handler | Confirmed by reading; test in BL-007 |
| 4 | llm-bot ignores `_meta` | Confirmed by reading; test in BL-010 |
| 5 | JSON Schema helper | Different from the TA: the SDK converts; design adjusted |
| 6 | Heartbeat and lifecycle select by server name | Confirmed by reading; tests in BL-029 |
| 7 | What `paths` drives | Documentation only |
| 8 | Route order of `GET /` | False; D-20 |
| 9 | `web/` reaches the staging build context | False for the sync; D-21 |
| 10 | oauth-flow port 3001 | Confirmed; still 3001 on 2026-12-15 |

## Staging Writes Made During the Sprint (All Approved)

- Migration 036 (BL-036).
- The `tool:inspect` grants and the `sprint-75-check` token row (REQ-012, REQ-017).
- Two `@BitBrat` counter chats (BL-042, REQ-033).
- Deploys by the human.

The token row `1cbffb64…` expires 2026-12-21. Removing it earlier is the human's choice.

## Branch Contents

Every commit in `origin/main..HEAD` is a `sprint(sprint-75-nblegy): …` commit, with two exceptions:
- 2 are the sprint's base: `6c02af3d` and `42646efd`, both `chore(planning)` changes to other sprints' manifests and the sprint index. The human made them on 2026-12-11 before the sprint started. They are not on `origin/main` (`a7114cda`); they are also on `origin/unjust/plort-jinger`. They will be part of the push unless the human says otherwise.

## Recommendation

Ready for handoff after the push. Exceptions to call out for completion:
- Discord sign-in not walked.
- AC-3, AC-6, AC-7 and AC-14 403 shown by tests only.
- The manual OAuth redirect step on staging.
