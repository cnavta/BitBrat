# BL-001 – Baseline (base b146af01)

Recorded 2026-12-19 on branch `feature/sprint-381-td8yje-sprint-tool-namespace-rework`, code unchanged from base (only planning artifacts committed, 916a5a2e). Node v24.22.1, fresh `npm ci`.

## Local checks (regression reference)

| Check | Result |
|---|---|
| `npm ci` | exit 0 |
| `npm run build` | exit 0 |
| `npm run lint` | exit 1 — **4 pre-existing errors**, all `no-case-declarations`, listed below |
| `npm run brat -- config validate` | exit 0 — "Config valid (validated against documentation/schemas/architecture.v1.json)" |
| `npx jest` | exit 0 — Suites: 581 passed, 38 skipped (619). Tests: 7027 passed, 317 skipped, 42 todo (7386). Snapshots: 2 passed. 72.5 s. One "worker failed to exit gracefully" warning (pre-existing teardown leak). |

Baseline lint errors (BL-002's validation script fails only on errors outside this list):

- `src/services/utility/scope-resolver.ts:167:9`
- `tools/brat/src/test-migration.ts:177:7`
- `tools/brat/src/test-migration.ts:182:7`
- `tools/brat/src/test-migration.ts:206:7`

Finding for BL-003: `config validate` uses the JSON schema `documentation/schemas/architecture.v1.json` as well as the zod schema, so the `toolNamespaces` section must be added to both.

## Staging snapshot (read-only)

SELECT-only queries through the IntelliJ "Staging BitBrat" connection; fixture export through `psql` in `bitbrat-staging-postgres-1` with `PGOPTIONS='-c default_transaction_read_only=on'`.

**platform_tool_registry — 289 rows, none deprecated, none without a namespace**

| source | rows | bit.* |
|---|---|---|
| mcp | 258 | 204 |
| internal | 30 | 11 |
| composition | 1 | 0 |

**Registry rows by namespace** (a row may have several):
ai/generation=1; api-gateway=11; auth=14; claim-check=17; context-pack=11; creative/image=1; disposition-service=11; domain=1; domain/creative=1; domain/image=1; event-router=14; event-stream-analyzer=17; image-gen-mcp=12; ingress-egress=11; llm-bot=14; oauth-flow=11; persistence=11; query-analyzer=14; reflex=17; scheduler=16; state-engine=14; story-engine-mcp=16; tavily-web-search=2; tool-orchestrator=30; utility=25.

**platform_tool_namespaces — 32 rows** (id=stored toolCount):
admin=222; ai/generation=1; ai/models=4; configuration=36; creative/image=1; creative/writing=19; domain=1; domain/analytics=53; domain/creative=1; domain/data=53; domain/image=1; domain/storytelling=19; domain/streaming=29; external=4; feature-flags=36; logging=18; monitoring=54; platform=204; platform/admin=222; platform/compositions=6; platform/config=36; platform/flags=36; platform/lifecycle=54; platform/logging=18; platform/models=4; platform/monitoring=54; platforms/obs=29; platform/tools=8; tavily-web-search=2; tooling=14; tool-orchestrator=30; video/production=29.

**llm-bot** (`bitbrat-staging-llm-bot-1`, log 2026-12-14T22:43:37Z): `bit.mcp_client.namespaces_connected` connected `utility, image-gen-mcp, domain, creative/image`, failed none, **totalTools 38**.

**Stored tool references**

| Table | Rows | Rows naming a tool | Tool names |
|---|---|---|---|
| reflexes | 10 | 7 | `mcp_bid_submit`, `mcp_counter_increment`, `mcp_obs-set-scene-item-enabled`, `mcp_obs-trigger-media-input-action` |
| compositions | 1 | 1 (`grockle`) | `mcp:get_state`, `mcp:generate_image` |
| schedules | 4 | 0 | — |
| routing_rules | 12 | 0 | — |

`bid.submit` and `counter.increment` are not renamed. The obs tools belong to inactive obs-mcp (TA Q8, known issue). `grockle` is replaced in BL-017.

## Golden fixture

`src/common/tool-namespaces/__tests__/fixtures/staging-registry-2026-12-19.tsv`: 289 rows, `id<TAB>canonicalName<TAB>source<TAB>origin`, identifiers only.

Origin counts: tool-orchestrator 30, utility 25, reflex 17, event-stream-analyzer 17, claim-check 17, story-engine-mcp 16, scheduler 16, state-engine 14, query-analyzer 14, llm-bot 14, event-router 14, auth 14, image-gen-mcp 12, persistence 11, oauth-flow 11, ingress-egress 11, disposition-service 11, context-pack 11, api-gateway 11, "Tavily Web Search" 2, composition 1.

Finding for BL-004/BL-005: the Tavily rows record their origin as the display name `Tavily Web Search` (`sourceMetadata.mcpServer`), while their namespace and the TA's `external/<server>` use the slug `tavily-web-search`. The resolver must match external tools by the import's server slug, and must not depend on the display name.
