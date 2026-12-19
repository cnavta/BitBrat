# Tool Workbench: Find, Compare and Explain Tools

The tool workbench (Sprint 75) is the `tools` module of [admin-ui](../services/admin-ui.md). It answers four questions about the tools the platform advertises to MCP clients: **what is in the registry** (catalog), **what does configuration A advertise that B does not** (comparison), **what exactly is this tool** (inspector) and **why is a tool absent from an endpoint** (explanation). A person uses the web application; an agent uses the dev MCP tools `tools.catalog`, `tools.compare`, `tools.inspect` and `tools.explain`. Both read the same HTTP API, and every agent result carries a `shareUrl` that opens the same inquiry in the browser. Everything is read-only. Every read needs the `tool:inspect` permission.

---

## Quick Start

| Who | How |
|---|---|
| Browser | Open `ADMIN_UI_PUBLIC_URL` (staging: `http://staging.bitbrat.lan:<port>`, see `docker ps`), sign in with an API token that has `tool:inspect` (or Twitch/Discord when OAuth sign-in is on), then **Catalog** or **Compare** |
| Agent | Dev MCP server (`node tools/brat/bin/dev-mcp.js --context staging`) with an API token that has `tool:inspect` in `BITBRAT_API_TOKEN` (or `.bitbrat.json`, `DEV_MCP_AUTH_TOKEN`, `BITBRAT_AUTH_TOKEN`) |
| Script | `curl -H "Authorization: Bearer $TOKEN" "$ADMIN_UI/api/v1/tools/comparison?env=staging&a=root&b=consumer:llm-bot"` |

Granting `tool:inspect` to a token: the SQL in [api-gateway permissions](../services/api-gateway.md#permissions), with `tool:inspect` as the permission. The dev MCP `.mcp.json` token is not an `api_tokens` row and cannot be used.

---

## Worked Inquiry: Where Does the Chat Bot Get `image.generate_with_notes`, and Why Not From `chat/story`?

`image.generate_with_notes` is a composition in the staging registry (it replaced `grockle` in Sprint 381). The questions: does llm-bot see it, through which endpoints, and why does the `chat/story` namespace endpoint not carry it?

### In the browser

1. Open **Compare**. Set **A** to `Root` and **B** to `llm-bot as deployed` (`consumer:llm-bot`: the endpoints llm-bot is actually connected to, read from llm-bot's `GET /_debug/mcp`). The address is now `/tools/compare?env=staging&a=root&b=consumer:llm-bot`.
2. Each side header shows its endpoints, capture time, state (`Complete`, `Partial`, `Failed`) and count. On staging (2026-12-19, after the Sprint 381 rollout) root advertised 289 tools; llm-bot's side was `ns:chat/creative` 2, `ns:chat/story` 5, `ns:chat/bidding` 8, `ns:chat/counters` 6, `ns:chat/memory` 1 (22 tools).
3. Type `image.generate_with_notes` in **Filter rows** and choose **Filter** (`q=image.generate_with_notes`). One row, badge **Same**: it is advertised on both sides under the same name. Side B lists one advertisement, `ns:chat/creative`; rows are matched by the registry ID each endpoint asserts, not by name.
4. Select the row. The **Inspector** opens beside the table (`sel=tool:image.generate_with_notes` is added to the address) with focus on its heading: identity, advertised names per endpoint, input/output schema, registry status, recorded access requirements, provenance, **Expected (architecture.yaml)** (`chat/creative`, badge Matches) and **Composition** (declared steps `retrieve_notes`, `prepare_prompt`, `image`; each call is a link to that tool, with "Back to image.generate_with_notes").
5. **Advertised names** also lists the observed endpoints that do not carry it, e.g. "Not advertised by ns:chat/story (captured …)". Choose **Why absent here?** beside `ns:chat/story`: "Omitted: it is not in this endpoint's namespace", with tool-orchestrator's evaluation time.
6. **Copy link** gives the address; **Copy for agent** gives the equivalent `tools.inspect` call. If the browser refuses the clipboard, the text is shown in a box labelled "Copy this text".

### Through the agent tools

```typescript
tools.compare({ context: 'staging', a: 'root', b: 'consumer:llm-bot', limit: 3 })
// summary { same, onlyA, ... }, totalRows, returnedRows 3, truncated true,
// shareUrl http://staging.bitbrat.lan:<port>/tools/compare?env=staging&a=root&b=consumer%3Allm-bot&diff=1

tools.inspect({ context: 'staging', selection: 'tool:image.generate_with_notes', a: 'root', b: 'consumer:llm-bot' })
// the same inspection the panel shows: advertisements on root and ns:chat/creative;
// composition steps retrieve_notes, prepare_prompt, image

tools.explain({ context: 'staging', toolId: 'image.generate_with_notes', endpoint: 'ns:chat/story' })
// { outcome: 'omitted', reason: 'not-in-namespace', detail: { namespaces: ['chat/creative'] }, evaluatedAt: ... }
```

With `differencesOnly: false`, `tools.compare` returns the same rows, summary and sides as the API (checked on staging, Sprint 75 BL-026). Both routes give the same answer: llm-bot gets `image.generate_with_notes` through `ns:chat/creative`; `chat/story` does not carry it because the composition is not in that namespace (`tool.explain` result checked on staging 2026-12-19, Sprint 381 BL-017).

---

## Views

| View | Route | Shows |
|---|---|---|
| Catalog | `/tools/catalog` | Registry tools (ID, canonical name, source, status, namespaces), filters `q`, `ns`, `source`, `status`; with `a`/`b`, also **Observed names** that match `q` |
| Compare | `/tools/compare` | One row per tool across A and B, badges, side headers with capture state and **Retry** per failed endpoint, **Filter rows** (`q`), **Differences only**, **Refresh** |
| Inspector | `sel=` on either view | One tool or one advertisement; "Not accessible or no longer present" when it went away |

`/tools` redirects to `/tools/catalog` and keeps the query.

**Comparison badges**

| Badge | `difference` | Meaning |
|---|---|---|
| Same | `same` | Advertised on both sides under the same name |
| Different spelling | `spelling` | Advertised on both, under different names (e.g. one side truncated, or an older build) |
| Only on A / Only on B | `only-a` / `only-b` | Advertised on one side; the other side was captured completely and does not have it |
| Indeterminate | `indeterminate` | At least one side is **unknown** (see below), so no difference can be claimed |

---

## What "Unknown" Means

The workbench never guesses. A value that could not be established is shown as unknown, not as absent:

| Where | Shown | Cause |
|---|---|---|
| A comparison side | "Unknown (capture incomplete)" (`state: unknown`) | The side's configuration could not be resolved (e.g. llm-bot could not be read for `consumer:llm-bot`), or an endpoint of that side was `Partial` or `Failed` (timeout after `ADMIN_UI_OBSERVE_TIMEOUT_MS`, unauthorized, unreachable, protocol error). "Absent" is only shown when every endpoint of the side was captured completely |
| Row identity | an advertised name without a registry ID (`identity.kind: unresolved`) | The endpoint did not assert a registry ID in `_meta` (`no-assertion`) or asserted a malformed one. Names are never matched to registry IDs by spelling |
| Inspector field | "Not recorded" | The registry row has no value for it |
| Inspector field | "Unavailable" | The read failed (e.g. a composition definition that could not be loaded) |
| Inspector "Expected (architecture.yaml)" | **Matches** / **Drift** | The namespaces `toolNamespaces` assigns the row, next to the ones it has (Sprint 381). Drift lists what is missing and what is not in the mapping; tool-orchestrator fixes it when `TOOL_NAMESPACE_SYNC=apply`, except on rows a person set (`namespaceAssignment: manual`). Not shown when admin-ui could not load a valid mapping (`admin_ui.tool_namespaces_unavailable`). See [Tool Namespaces](./tool-namespaces.md) |
| Why absent here? | "Cause: Unknown." (`outcome: unknown`) | tool-orchestrator could not be asked or answered in an unexpected form; no reason is invented |
| `registry.available: false` | registry-derived columns empty | The registry snapshot could not be read; observations are still shown |

**Identity evidence**: tool-orchestrator puts the registry ID of each advertised tool in `tools/list` `_meta` under `bitbrat.ai/registry` as `{ toolId, derivation }` (Sprint 75). That assertion is how the workbench knows that two differently spelled names (for example, one truncated) are the same tool. See [tool-orchestrator: advertised names and `_meta`](./tool-orchestrator.md#advertised-names-_meta-and-the-explanation-read-sprint-75).

---

## Reference Grammar

The browser address, the HTTP API and the agent tools use the same parameters (`inquirySchema` in `src/types/tool-workbench.ts`).

| Parameter | Agent argument | Value |
|---|---|---|
| `env` | `context` | Environment name; must equal admin-ui's `ADMIN_UI_ENVIRONMENT`, else 409 |
| `q` | `query` | Fragment of a registry ID, canonical name or description (≤ 200) |
| `ns` | `namespace` | Namespace path filter |
| `source` | `source` | `internal`, `mcp` or `composition` |
| `status` | `status` | Registry status, e.g. `active` |
| `a`, `b` | `a`, `b` | Configuration reference (below) |
| `diff` | `differencesOnly` | `1` = differences only (browser default off; `tools.compare` default **true**) |
| `sel` | `selection` | Selection reference (below) |
| `refresh` | `refresh` | `1` bypasses the caches for one request. Never written into a link. API flags accept `1`/`0` only (`refresh=true` is 400) |

**Configuration reference** (`a`, `b`)

| Form | Meaning |
|---|---|
| `root` | tool-orchestrator `/mcp` |
| `ns:<path>[,<path>…]` | One or more namespace endpoints, e.g. `ns:chat/bidding,chat/creative` → `/mcp/chat/bidding`, `/mcp/chat/creative`. Invalid entries are listed under `notes.rejected` |
| `consumer:llm-bot` | "llm-bot as deployed": the endpoints llm-bot reports in `GET /_debug/mcp`. If llm-bot cannot be read the side says so (`consumer_unreachable`) |

**Endpoint reference** (`endpoint` of an explanation): `root` or `ns:<path>`, path `^[a-z0-9-]+(/[a-z0-9-]+)*$`.

**Selection reference** (`sel`)

| Form | Selects |
|---|---|
| `tool:<registry id>` | A registry tool, e.g. `tool:mcp:tavily-search`, `tool:image.generate_with_notes` |
| `adv:<endpoint>\|<advertised name>` | An advertisement with no registry identity, e.g. `adv:root\|legacy_tool` |

Order in a link: `env, q, ns, source, status, a, b, diff, sel`. Filters replace the browser history entry; selections push one, so **Back** returns to the previous selection. Every link carries `env`.

---

## Agent Tools

| Tool | API | Notes |
|---|---|---|
| `tools.catalog` | `/api/v1/tools/catalog` | `query`, `namespace`, `source`, `status`, `a`, `b`, `limit`, `offset`, `refresh` |
| `tools.compare` | `/api/v1/tools/comparison` | `a`, `b` required; `differencesOnly` (default true) and `limit` (default 200) are applied by the tool; returns `totalRows` (after `differencesOnly`), `returnedRows`, `truncated` and the unchanged `summary` |
| `tools.inspect` | `/api/v1/tools/inspection` | `selection` required; `shareUrl` opens on Compare when `a` and `b` are given, otherwise on Catalog |
| `tools.explain` | `/api/v1/tools/explanation` | `toolId`, `endpoint` required; `shareUrl` opens the tool's inspection |

admin-ui's URL, first match wins: `ADMIN_UI_URL`; `executionContexts.<name>.runtime.adminUi.url` in `architecture.yaml`; Docker discovery of the `admin-ui` container on a docker-compose context's host; otherwise an error naming `ADMIN_UI_URL`. Full parameters: [dev MCP tool reference](./mcp-dev-tools-reference.md#tool-workbench).

---

## Caching and Freshness

- Endpoint observations are cached `ADMIN_UI_OBSERVATION_TTL_MS` (15 s), the registry snapshot `ADMIN_UI_REGISTRY_TTL_MS` (15 s). Each side header and the inspector show when the data was captured (the API also returns `fromCache`).
- **Refresh** (browser) or `refresh: true` (agent) re-captures; the address, the marked row and the open inspector stay.
- An endpoint named by both sides is captured once per request.

## Related

- [admin-ui service](../services/admin-ui.md): routes, sign-in, permissions, settings
- [tool-orchestrator MCP endpoints](./tool-orchestrator.md#mcp-endpoints-root-and-namespaces-sprint-73): root order and cap, namespace endpoints, `_meta`, `tool.explain`
- [llm-bot tool provider connections](../services/llm-bot.md#tool-provider-connections)
