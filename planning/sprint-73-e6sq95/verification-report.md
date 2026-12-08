# Sprint 73 Verification Report

**Sprint**: sprint-73-e6sq95 (llm-bot Multi-Namespace MCP Connections)
**Branch**: `feature/sprint-73-e6sq95-sprint-73-llm-bot-multi-namesp` (base `72c75d78`, Release 0.54.0)
**Status**: implementation, local validation and staging end-to-end validation complete; ready for handoff (BL-011).
**Plan**: execution-plan.md rev. 3 (rev. 2 approved in REQ-004; amendment BL-012/D10/AC 11 approved in REQ-005).

## Summary

| Category | Items |
|----------|-------|
| Completed | BL-001 … BL-012 (BL-011 completes with this report, the learning artifacts and the push) |
| Partial | none |
| Deferred / cancelled | none |
| Blocked | none |

## Acceptance criteria (execution-plan §6)

| AC | Result | Evidence |
|----|--------|----------|
| 1. Unset/empty → one `tool-orchestrator` connection, same URL as before | PASS | `mcp-client-profile.test.ts` "legacy mode" cases compare name and URL with the pre-Sprint-73 rule for the default, `…/mcp` and base forms, and `''`/`'   '` |
| 2. `platform, Domain/Creative ,,platform/admin` → exactly `/mcp/platform` and `/mcp/domain/creative` | PASS | `mcp-client-profile.test.ts` "opens exactly one connection per valid namespace…"; `namespace-endpoints.test.ts` plan example |
| 3. Four URL forms → `/mcp/<ns>`; never nested `/mcp`; path below `/mcp` dropped with warn | PASS | `namespace-endpoints.test.ts` URL tables and "never builds a URL with /mcp twice"; profile tests for the warn; staging URLs built from the base form (`evidence/bl-010-staging-e2e.md`) |
| 4. Invalid entry dropped with error; all invalid → no connection, error names the variable, llm-bot starts | PASS | `mcp-client-profile.test.ts` "drops an invalid entry…", "fails closed…" (3 inputs) |
| 5. One namespace fails → others usable; failed one retried | PASS | `mcp-client-profile.test.ts` partial-failure case; `mcp-client-profile-retry.test.ts` (real manager: healthy namespace executes, failed one rescheduled and retried); staging startup race recovered by retry (BL-010) |
| 6. Shared tool survives disconnect/refresh of one owner, executable through the other; removed only when no owner; same for resources/prompts | PASS | `client-manager-shared-ownership.test.ts` (10 cases; 6 fail on the base manager); `mcp-client-profile-namespaces.test.ts` (real SDK); staging `grockle` shared by `domain` and `creative/image`, registered once |
| 6a. Empty namespace connects with zero tools and a warn; refresh stays ok | PASS | Real SDK returns `{"tools":[]}` (REQ-004 log); `mcp-client-profile-namespaces.test.ts` `/mcp/empty`; `mcp-namespace-endpoints.test.ts` empty namespace; `-32601` fallback test |
| 7. `refreshTools()` refreshes every namespace with per-server results; Sprint 72 refresher unchanged | PASS | `mcp-client-profile.test.ts` refresh cases; `llm-bot-service.ts` unchanged since base (validate script); staging `bit.mcp_client.namespaces_refreshed` ok after a lifecycle event |
| 8. `ENABLE_TOOL_ORCHESTRATOR=false` → variable ignored with one warn; `MCP_GATEWAY_URL` used | PASS | `mcp-client-profile.test.ts` "tool-gateway mode" |
| 9. Build clean; targeted and full suites pass | PASS | `validate_deliverable.sh` 38 passed / 0 failed; full jest 518 suites, 5770 tests, 0 failed (twice); baseline had no failures (`evidence/bl-001-baseline.txt`, `evidence/bl-009-validation.txt`) |
| 10. Staging: one `gateway_connected` per namespace; `/_debug/mcp` lists them connected; registry only from those namespaces; `@BitBrat` chat tool call arrives with arguments | PASS | `evidence/bl-010-staging-e2e.md`: 4 connected, 38 ids identical to the `tool_registry` query, chat `74d5b980-…` called `counter.get` via `/mcp/utility`, orchestrator `hasArgs: true` on the namespace route, reply quotes the counter name. Note: the namespace route logs `hasArgs`, not `toolArgsKeys` (the field named in the AC belongs to the root path); the reply content confirms the argument value arrived |
| 11. Orchestrator `/mcp/<ns>`: initialize, list, call with real SDK; prefix filtering; 401 without token; 400 for invalid path | PASS | `mcp-namespace-endpoints.test.ts` (10 cases; 8 fail on the base orchestrator); staging probe: 401 without token, 200 with, 400 `Bad_NS` |

## Backlog reconciliation

| Item | Status | Evidence | Commit(s) |
|------|--------|----------|-----------|
| BL-001 baseline | done | `evidence/bl-001-baseline.txt` | `80144c70` |
| BL-002 namespace helper | done | `namespace-endpoints.ts` + 38 tests | `a8baa467` |
| BL-003 shared ownership | done | `client-manager-shared-ownership.test.ts` | `cb15c48c` (+ `-32601` refresh case in `60f8583c`) |
| BL-004 multi-namespace connect | done | profile tests (stub + real manager) | `57ec0d18`, flake fix `95de5458` |
| BL-005 aggregate refresh | done | profile refresh tests | `60f8583c` |
| BL-006 real-SDK test | done | `mcp-client-profile-namespaces.test.ts` | `cbd740a7` |
| BL-007 configuration | done | `architecture.yaml`, `env/local/llm-bot.yaml`, `brat config validate` | `8e9745f9` |
| BL-008 documentation | done | llm-bot.md, environment-variables.md, bit-model doc; link check | `1d08a4a0` |
| BL-012 orchestrator endpoints (REQ-005) | done | `mcp-namespace-endpoints.test.ts`; guide section | `e7acce25` |
| BL-009 validation | done | `validate_deliverable.sh`, `evidence/bl-009-validation.txt` | `95de5458` |
| BL-010 staging E2E | done | `evidence/bl-010-staging-e2e.md`; decision REQ-007 | `1aa39c7f` |
| BL-011 closeout | done at push | this report, `retro.md`, `key-learnings.md`, `publication.yaml` | closeout commit |

Every `done` item has evidence; no item is blocked, deferred or cancelled.

## Deviations from the plan

1. **Scope amendment (REQ-005)**: the plan's baseline said tool-orchestrator already served `/mcp/<namespace>`. A read-only staging probe showed every namespace request answered 500 (the route called a method that never existed) and the route had no auth. With the human's approval, BL-012 (D10) fixed tool-orchestrator; plan rev. 3 records it.
2. **Empty namespaces (D9/AC 6a)**: the plan expected `-32601`; the real SDK returns an empty list. No special handling was needed; the `-32601` handling stays as a defensive fallback.
3. **AC 10 log field**: the namespace route logs `hasArgs`, not `toolArgsKeys`; the evidence uses `hasArgs: true` plus the reply content.
4. **Execution order**: BL-012 ran after BL-008 and before BL-009 (appended item, declared order kept).
5. **Additions inside approved scope**: `McpClientManager.getServerToolIds` (read-only accessor for BL-004 logging); `Bit.mcpAuthMiddleware` (base auth extracted unchanged so BL-012 reuses it); the test-only stub of the `tool_usage` audit store in new tests that execute tools.
6. **Timing flake** in a new Sprint 73 test (`mcp-client-profile-retry.test.ts`) found in a full-suite rerun and fixed in `95de5458`.

## Known exceptions and notes

- Staging keeps `TOOL_ORCHESTRATOR_NAMESPACES=utility,image-gen-mcp,domain,creative/image` (REQ-007): staging llm-bot sees 38 tools instead of root `/mcp`'s 288. The overlay line is in the main checkout's untracked `env/staging/llm-bot.yaml`; until this branch merges, a deploy from the main checkout runs the old llm-bot code, which ignores it.
- The orchestrator's explicit `POST /mcp` route is unreachable in a running service (the base class registers `/mcp` first); left in place with a comment.
- Pre-existing broken documentation links (6) are untouched and allow-listed in the link check.
