# BL-032 – Documentation (done 2026-12-14)

## TA §10.4 files

| File | Change |
|---|---|
| `documentation/services/admin-ui.md` | **New**: purpose, routes, error envelope, sign-in (principal order, permission resolver, OAuth flow), `tool:inspect`, settings, deployment (port not pinned), adding a module, troubleshooting |
| `documentation/guides/tool-workbench.md` | **New**: quick start, one worked inquiry (`grockle`, root vs `consumer:llm-bot`) in the browser and through `tools.compare` / `tools.inspect` / `tools.explain` (values from the staging walks of BL-023, BL-024, BL-026), views and badges, what "unknown" means, reference grammar, agent tools, caching |
| `documentation/guides/tool-orchestrator.md` | New section "Advertised Names, `_meta` and the Explanation Read (Sprint 75)": name rules and derivations, omission reasons, `_meta` key `bitbrat.ai/registry`, `tool.advertisement.explain` input/answer/reasons, tests. Endpoint table, root order, own-tool rows were already written in BL-027–BL-029 |
| `documentation/services/llm-bot.md` | Root order was already written (BL-027); added that admin-ui reads `GET /_debug/mcp` for `consumer:llm-bot` |
| `documentation/services/api-gateway.md` | `tool:inspect` row in the permissions table |
| `documentation/guides/mcp-dev-tools-reference.md` | "Tool Workbench" section (four tools, token, URL resolution, errors) and four summary rows. The heading "Available Tools (9 total)" was already wrong (the summary listed 12, and the server has more tools than the summary); the count was removed |
| `documentation/reference/environment-variables.md` | "admin-ui (Sprint 75)" (16 names incl. `ADMIN_UI_HOST_PORT`) and "oauth-flow: Operator Sign-in (Sprint 75)" |
| `documentation/reference/secrets-catalog.md` | `ADMIN_UI_SESSION_SECRET`, `OPERATOR_LOGIN_SECRET`, admin-ui under `MCP_AUTH_TOKEN` (quick reference 10 → 11 services) |
| `CLAUDE.md` | Pattern 12: admin-ui modules and the tool workbench |
| `architecture.yaml` | admin-ui entry existed (BL-012); oauth-flow optional sign-in settings added as comments. Parsed with js-yaml; `tools/brat/src/config` Jest 10 suites / 95 tests and the architecture test (11) pass |

Every claim was checked against the code while writing (route list, error status map in `http/errors.ts`, principal order in `auth/principal.ts`, `parseLoginClients`, `VALID_ADVERTISED_NAME`, `REGISTRY_META_KEY`, UI labels such as "Filter rows" and "Not advertised by …"). Three wording errors found that way were corrected before commit: the comparison search label, the inspector's absent wording, and the wrong-environment link (it opens the inquiry on the environment the user is on).

## Deviations

TA §13 rows D-22 to D-31 added, each with its request-log turn: port not pinned (REQ-010), manual sign-in redirect (REQ-010), grants on four rows plus a new token row (REQ-012, REQ-017), CompositionRegistry fix (REQ-019), evidence file name (REQ-017), AC-6 / AC-14 403 test-only (REQ-028), client wrong-environment guard (REQ-026), `totalRows` meaning, `shareUrl` page, discovery name guard (REQ-027).

## Checks

`python3 -I planning/sprint-75-nblegy/evidence/bl-032-doccheck.py <9 files>`:

1. **Settings coverage**: every upper-case name quoted in `src/services/admin-ui/config.ts` plus the `OPERATOR_LOGIN_*` names read in `src/common/config.ts` (20 names) appears in `environment-variables.md`; the three secrets also have a `###` entry in `secrets-catalog.md`. Result: 20/20 OK.
2. **Links**: 95 relative links in the nine changed files (outside code blocks), file and heading anchor checked. Every link added by this item resolves. 8 fail, all present at the sprint's merge base with `origin/main` (not introduced here, not fixed here):
   - `tool-orchestrator.md`: `../reference/tool-registry-schema.md`, `../reference/model-registry-schema.md`, `./mcp-integration.md`, `./rbac-configuration.md`
   - `environment-variables.md`: `../guides/execution-contexts.md` (twice)
   - `secrets-catalog.md`: `../guides/execution-contexts.md`
   - `CLAUDE.md`: `../planning/sprint-359-brat-cli-reorganization/oclif-migration-guide.md`
   Follow-up for the retro (BL-041).

Anchors are computed GitHub-style (lower case, punctuation other than `-`/`_` removed, spaces → `-`).

## Correction (2026-12-14, REQ-029)

The worked inquiry in `documentation/guides/tool-workbench.md` as committed in `9dd77586` was wrong in part. It said the `grockle` row is "Only on A" and that llm-bot does not get it. That was my own inference from the summary counts and I did not check the row. BL-023's evidence and the BL-025 walk both show badge **Same**: llm-bot gets it through `ns:domain` and `ns:creative/image`, and `ns:utility` / `ns:image-gen-mcp` do not carry it (explanation for `ns:utility`: not-in-namespace). The section was rewritten to these observed facts. The "unknown" table now also names an unresolvable configuration (e.g. llm-bot unreadable) as a cause, per `presence()` in `src/common/tool-discovery/compare.ts`.
