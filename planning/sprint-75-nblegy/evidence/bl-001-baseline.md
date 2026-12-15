# BL-001 Baseline (base 42646efd, recorded 2026-12-11)

Branch `feature/sprint-75-nblegy-sprint-75-tool-management-ui-t`, commit `f49d1fc7` (planning files only; no source change since the base).

## Local checks

| Check | Result |
|---|---|
| `npm run build` | exit 0 |
| `npm run brat -- config validate` | exit 0 ("Config valid (validated against documentation/schemas/architecture.v1.json)") |
| `npm run lint` | exit 1, 4 errors, all `no-case-declarations`: `src/services/utility/scope-resolver.ts:167`; `tools/brat/src/test-migration.ts:177`, `:182`, `:206`. No file this sprint is planned to touch. |
| `npx jest` (full) | exit 0. Test Suites: 536 passed, 38 skipped, 574 total. Tests: 5989 passed, 316 skipped, 42 todo, 6347 total. Snapshots: 2 passed. Time 39 s. |

Consequence for `validate_deliverable.sh` (BL-003): ESLint runs on the files the sprint touches; the four baseline errors are named in the script header and are accepted only as these exact four.

## Local stack (observation only; the human directed staging as the only runtime target, REQ-007)

- `npm run local` (= `brat bit deploy --all --context local --loki`) fails: `docker compose build --pull` is refused with `pull access denied ... insufficient_scope` for `docker.io/library/bitbrat-base:latest`. The base image `bitbrat-base:latest` had just been built locally. Cause: `tools/brat/src/orchestration/docker/orchestrator.ts:187,251` always passes `--pull` (Sprint 65 change); Docker 29.10.1 tries to pull a local-only image. 19 of 19 deployments failed.
- With a session-only `docker` wrapper on `PATH` that removes the `--pull` argument (a file under `/tmp`, not in the repository), the same command deployed 19 of 19 services. 17 containers were healthy; `context-pack` was unhealthy (it is unhealthy on staging too).
- The local database had no table `platform_tool_registry` (migrations are not applied by the deploy).
- The local tool-orchestrator logged repeated `mcp.client_manager.connect_error` and `mcp.config.env_ref.unresolved` (`MCP_AUTH_TOKEN`) for its upstream Bits; an MCP `listTools` probe against it did not return.
- The stack was taken down with `npm run local:down` (containers stopped).
- Not fixed in this sprint (follow-up): the `--pull` behaviour of `brat bit deploy` for a locally built base image.

## Staging baseline (read-only)

Host `staging.bitbrat.lan`. Method: `docker ps`, `docker inspect` (variable names only), a node probe copied into and run inside the tool-orchestrator container using the container's own `MCP_AUTH_TOKEN` (never printed; probe file removed afterwards), `psql` through a script file in the postgres container (count and permission queries only).

- Containers: 26 running (**corrected in BL-034**: this file first said 25; recounted from `docker ps -a`: 22 healthy, 1 unhealthy, 3 with no health check; all were up 2 days both times), all `healthy` except `context-pack` (unhealthy), `nats-box`, `ollama`, `promtail` (no health check); all up 2 days. One exited container: `bitbrat-staging-bitbrat-base-1` (exit 0, the build-only base).
- `platform_tool_registry`: 259 rows, 259 `active`.
- `tools/list` observed through the MCP SDK client:

  | Endpoint | Tools | Pages | `bit.*` | other | with `_meta` |
  |---|---|---|---|---|---|
  | `/mcp` (root) | 288 | 1 | 215 | 73 | 0 |
  | `/mcp/utility` | 25 | 1 | 11 | 14 | 0 |
  | `/mcp/domain` | 1 | 1 | 0 | 1 | 0 |

  Root serves 288 tools although the default cap is 200: staging sets `MCP_MAX_TOOLS_LIST` (variable name present; value not read), and the cap is not binding there. Consequence: BL-027 (root order) changes nothing on staging today.
- The one tool on `/mcp/domain` is advertised as `domain.domain/creative.domain/image.creative/image.ai/generation.grockle` (five namespaces joined, containing `/`).
- llm-bot `GET /_debug/mcp` (from inside the llm-bot container): `servers` is an object keyed by server name (`tool-orchestrator:utility`, `tool-orchestrator:image-gen-mcp`, ...), each with `status` (`connected`), `discoveryCount`, `tools` (names such as `mcp:utility.bid.getMax`), `transport`. This confirms the shape TA §4.2 assumes.
- `api_tokens`: 4 rows (id prefixes `2a9f073c`, `383613ab`, `6333537d`, `a6f2a0a1`), every `permissions` value is `[]`. No row holds `mcp:import`. BL-042 identifies the dev MCP's token row by hashing the token locally.
- tool-orchestrator image age: 2 days. No staging write was made.
