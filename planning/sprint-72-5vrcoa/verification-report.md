# Sprint 72 Verification Report

**Sprint**: sprint-72-5vrcoa (Extensibility: External MCP Server Import)
**Branch**: `feature/sprint-72-5vrcoa-sprint-72-extensibility-extern` (base `48028894`, Release 0.53.0)
**Status**: implementation and local validation complete; staging end-to-end (BL-017) pending human confirmation of the deploy plan.

## Local validation (BL-016)

`planning/sprint-72-5vrcoa/validate_deliverable.sh` at head `d6619de5` + the uncommitted BL-016 script (2026-12-04 ~16:15Z):

| Step | Result |
|------|--------|
| Dependencies, artifacts (24 files) | PASS |
| Contracts: 7 topic constants, 6 guards, `Ingress.principal`, 7 topics in `architecture.yaml` and the catalog, v1 topics marked deprecated, 3 schemas compile, flag default false, no Sprint 72 env key in `architecture.yaml`, seeded routing rule, local dev grant, no uid/prefix permission lookup, `tool.import` stub gone, flag-gated subscription, remote-name/no-`_meta` execution, no-redirect transport, backlog validity | PASS |
| Docs: guide sections, REQ-008 deprecation timeline, link check (104 links, 0 broken; 10 pre-existing allowed) | PASS |
| `npm run build`, `brat config validate`, `brat tool import --help`, ESLint on the 73 changed TS files | PASS |
| Sprint 72 targeted suites (contracts, flags, gateway hardening, routing, import, probe, refresh, entry points, chain) | PASS |
| Full `npx jest` (without the agent-dev provisioning suites, see below) | PASS |
| Residue: `.brat/ephemeral-contexts.yaml`, `env/agent-dev-*` | PASS |
| **Total** | **77 passed, 0 failed, 1 warning** (uncommitted `backlog.yaml` at run time) |

The first run (REQ-025) failed only its residue check: `tools/brat/src/dev-mcp/tools/agent-dev.test.ts` ("provision returns JSON response") scaffolds a real agent-dev context into the repository. The residue was removed (no containers existed), the suite was added to the script's exclusions (with `agent-dev-e2e`, `agent-dev-context-manager`, `environment-validation`; they test no Sprint 72 code), and the re-run passed. To be re-run at the closeout head (BL-018).

## Backlog evidence (implementation)

| Item | Result | Evidence |
|------|--------|----------|
| BL-001 | Staging read-only baseline | request-log REQ-009 |
| BL-002, BL-003 | Contracts; flag and settings | REQ-011, `371b7f11` |
| BL-021 | Tool events v2; idempotency fix | REQ-012, `afc56f5d` |
| BL-004 | Import policy | REQ-013, `53a5c298` |
| BL-005 | Fixture server | REQ-014, `a92fa684` |
| BL-006 | Client and adapter support; execution fix | REQ-015, `720e47bb` |
| BL-019 | Gateway hardening; seeded-token fix | REQ-016, `0d939bef` |
| BL-020 | Routing rule | REQ-017, `a36b8ae4` |
| BL-007 | Import handler | REQ-018, `2a3ebd7c` |
| BL-008 | Re-import and removal | REQ-019, `fb701d0a` |
| BL-009 | Liveness probe | REQ-020, `b47585eb` |
| BL-011 | `brat tool import` | REQ-021, `27a7874f` |
| BL-012 | dev MCP `mcp.import`; context gateway URLs | REQ-022, `451c6992` |
| BL-013 | llm-bot tool refresh | REQ-023, `f46f4daf` |
| BL-014, BL-015 | Documentation; migration guide | REQ-024, `d6619de5` |
| BL-016 | Validation script | REQ-025 |
| BL-010 | Cancelled (human direction, REQ-005/REQ-006) | — |

## Staging end-to-end (BL-017)

Pending: the deploy plan is presented to the human first (AGENTS.md; Sprint 71 LEARN-006). Scenarios S1–S13 and results will be recorded here.
