# BL-001 – Baseline on the kept branch base

Recorded 2026-12-08T22:34Z–22:36Z on `0e1694a4` (branch `feature/sprint-74-825vr9-sprint-74-follow-up-items-from`, no sprint commits yet). The base was kept by the human's decision D1 (REQ-003).

## Build and configuration

| Check | Result |
|-------|--------|
| `npm run build` (`tsc -p tsconfig.json`) | exit 0 |
| `npm run brat -- config validate` | exit 0, "Config valid (validated against documentation/schemas/architecture.v1.json)" |
| `node_modules` | present, installed from this base's `package-lock.json` (2026-12-08 16:40 local); `npm ci` not re-run |

## Full `npx jest`

556 suites: 516 passed, **2 failed**, 38 skipped. 6128 tests: 5768 passed, **2 failed**, 316 skipped. `git status` after the run shows no residue.

| Failing test | Decisive line | Attribution |
|--------------|---------------|-------------|
| `src/common/__tests__/feature-flags-sprint71.test.ts` › "Sprint 71 settings are never required keys (D10 source guard) computes none of them as required for any service" | `Expected value: "tool-orchestrator"`; received the service list of `architecture.yaml` without it | Caused by the base: `architecture.yaml` on `0e1694a4` has no `tool-orchestrator` service |
| `src/common/__tests__/feature-flags-sprint72.test.ts` › "Sprint 72 settings are never required keys (D12 source guard) computes none of them as required for any service" | `Expected: ArrayContaining ["tool-orchestrator", "api-gateway"]` | Same cause |

Reference: Sprint 73's closing run on its own branch was 518 suites passed, 0 failed (5770 tests). The two tests above are the whole difference. They are expected to fail for the rest of this sprint and are not sprint regressions.

## Active services declared by `architecture.yaml`

| | Base `0e1694a4` | `origin/main` `5b6ed3e2` |
|---|---|---|
| Services defined | 20 | 21 |
| Active | 19 | 19 |
| Active only here | `tool-gateway` | `tool-orchestrator` |
| Inactive | `obs-mcp` | `obs-mcp`, `tool-gateway` |
| Not defined | `tool-orchestrator` | – |

`infrastructure/docker-compose/services/` has `tool-orchestrator.compose.yaml` and `tool-gateway.compose.yaml.deprecated` (identical on both commits). Input for the BL-018 deploy decision: a deploy driven by this base's `architecture.yaml` does not list `tool-orchestrator` and lists `tool-gateway`, which has no active compose file.

## Staging (read-only, 2026-12-08T22:35Z)

- 27 `bitbrat-staging-*` containers, all created 2026-12-08T00:46Z (the Sprint 73 deploy, REQ-006 of that sprint). 26 up; `bitbrat-base` exited 0 (build-only). `context-pack` reports **unhealthy** (its health probe's `curl` exits 22, an HTTP error status); every other service with a health check is healthy.
- `platform_tool_registry`: 259 rows, all `active`; 0 rows with origin `tool-orchestrator`.
- llm-bot: `bit.mcp_client.namespaces_connected` with `utility`, `image-gen-mcp`, `domain`, `creative/image`; 0 failed; 38 tools.
- llm-bot registry schema lookups since the deploy: 4 LLM requests, 168 `bit.llm.prepareToolsForLlm.schema_fallback` lines (`reason: not_in_postgresql`) = 4 × 42 tools; no lookup matched (input for BL-009).
- No stopped Bit container exists, so no exit codes from a previous stop are available.
- JSONB key order (input for BL-007): `select '{"bb":1,"a":2,"ccc":3,"ab":{"zz":1,"y":2}}'::jsonb::text` returns `{"a": 2, "ab": {"y": 2, "zz": 1}, "bb": 1, "ccc": 3}`: shorter keys first, then bytewise, at every level.

No staging write was made.
