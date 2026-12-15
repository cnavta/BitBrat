# BL-038: Staging Acceptance on the Final Head

Observed 2026-12-15 14:23 UTC (REQ-033). Staging runs the final code (see `bl-037-staging-deploy.md`). Read-only: the dev MCP server (`node tools/brat/bin/dev-mcp.js --context staging`) and the admin-ui API, both using the `1cbffb64…` token, which was never printed. Helper: `/tmp/s75/bl038.py`.

## Token row

`api_tokens` `1cbffb64…` has permissions `["tool:inspect"]`. No token value was selected.

## AC-4: `root` compared with `consumer:llm-bot`

| Side | Endpoint | Captured (UTC) | State | Tools |
|---|---|---|---|---|
| A | root (`/mcp`) | 14:23:10.353 | complete | 289 |
| B | ns:utility | 14:23:10.382 | complete | 25 |
| B | ns:image-gen-mcp | 14:23:10.386 | complete | 12 |
| B | ns:domain | 14:23:10.389 | complete | 1 |
| B | ns:creative/image | 14:23:10.370 | complete | 1 |

Summary: same 38, spelling 0, onlyA 251, onlyB 0, indeterminate 0, unresolved 0 (289 rows). The data contains rows in two classes, same and onlyA. There are no spelling, onlyB or indeterminate rows on staging; tests cover those classes (BL-016, BL-023). Side B resolved from llm-bot's own connections and has no rejected, collapsed or duplicate notes.

## AC-9: `grockle` inspected

- Resolution: `registry-tool`. Source: composition. Status: active. Missing fields: none.
- Advertised as `domain.domain/creative.domain/image.creative/image.ai/generation.grockle` on root, ns:domain and ns:creative/image. All three captures are complete.
- Composition `grockle` v1, sequential, relationship declared:

| Step | Kind | Call | Condition | Bindings |
|---|---|---|---|---|
| `retrieve_notes` | call | `mcp:get_state` (found) | none | `keys` |
| `prepare_prompt` | value | none | `exists` steps `/retrieve_notes/text` | `then` (notes + description template) / `else` (description template) |
| `generate_image` | call | `mcp:generate_image` (found) | none | `prompt` ← steps `/prepare_prompt/prompt_text` |

- Returns: `imageUrl` ← steps `/generate_image/text`.
- Both calls resolve to registry tools.
- Side note: the tool's health shows unhealthy with "No invocations found" (188 consecutive failures). This is the registry health record. It doesn't affect the inspection and is not a Sprint 75 change.

## AC-12: dev MCP compared with the API

The dev MCP lists `tools.catalog`, `tools.compare`, `tools.inspect` and `tools.explain`.

| Check | Result |
|---|---|
| `tools.compare` (differencesOnly false) rows vs `GET /api/v1/tools/comparison` | equal (289 rows) |
| summary | equal |
| sides, with capture times removed | equal |
| `tools.inspect` `tool:grockle` vs `GET /api/v1/tools/inspection` | exactly equal (the observation came from the 15 s cache) |

shareUrls:
- compare: `http://staging.bitbrat.lan:3028/tools/compare?env=staging&a=root&b=consumer%3Allm-bot`
- inspect: `http://staging.bitbrat.lan:3028/tools/compare?env=staging&a=root&b=consumer%3Allm-bot&sel=tool%3Agrockle`

## AC-11: shareUrl opened by the human

Pending. The human opens the inspect shareUrl above in their own browser.

## Checks assigned by BL-019

- AC-6 (an unasserted name stays its own row): still none on staging. All 289 root tools carry `_meta` (BL-037). Shown by tests only (TA D-27).
- AC-14 403 (a principal without the permission): every token row holds `tool:inspect`. A non-operator OAuth sign-in would show the no-access path; that check is pending with the human (BL-039, AC-13). Otherwise it is shown by tests only (TA D-27).

## Update 2026-12-15 (REQ-034): AC-11 done

The human opened the inspect shareUrl in their own browser and reports it works. At 15:43:12Z admin-ui answered `/session`, `/configurations`, `/comparison` and `/inspection` with 200, so the page loaded the inquiry. Capture times are newer than the 14:23 walk, because the 15 s observation cache had long expired.
