# Tool Namespaces

**What**: A namespace is a named, purpose-targeted slice of the tool registry. tool-orchestrator serves each one at `/mcp/<namespace>`; a consumer such as llm-bot lists the namespaces it wants in `TOOL_ORCHESTRATOR_NAMESPACES` and sees only those tools.
**How**: `architecture.yaml` `toolNamespaces` maps tools to namespaces. tool-orchestrator applies the mapping to every registry row it writes. The `TOOL_NAMESPACE_SYNC` setting decides what happens to rows that already exist.
**Why**: Agents get small, relevant tool lists (fewer tokens, better tool choice). Tool names never depend on namespaces, so one tool can appear in several views under one name.

Design: [sprint 381 technical architecture](../../planning/sprint-381-td8yje/technical-architecture.md). Code: `src/common/tool-namespaces/` (contract, resolver, loader), `src/apps/tool-orchestrator-service/modules/registry/namespace-sync.ts`.

---

## Kinds

| Kind | Purpose | Rule |
|---|---|---|
| `capability` | Groups functional tools by what they do (`chat/bidding`) | Every functional tool is in **exactly one** |
| `view` | A curated cross-cutting set for one purpose (`chat/moderation`, `admin/diagnostics`) | Any number per tool; may only list tools a capability already covers |
| `group` | A top-level parent (`chat`, `admin`) | Description only |
| `holding` | `fleet`, `external`, `unassigned` | Their children are generated (below) |

Generated children, never listed in the mapping:

| Path | Holds |
|---|---|
| `fleet/<service>` | The `bit.*` control plane of one Bit, and nothing else |
| `external/<server>` | Imported external MCP tools that no entry maps yet |
| `unassigned/<service>` | Functional tools no entry maps. **Fail closed**: no consumer profile includes it, and a call is refused for every caller (Sprint 384, below). Logged as `tool_registry.namespace_unassigned` (warn) |

## The tree

| Namespace | Kind | Tools |
|---|---|---|
| `chat/creative` | capability | `image.generate`, `image.generate_with_notes` |
| `chat/story` | capability | `story.start`, `story.get_scene`, `story.take_action`, `story.save_scene`, `story.update_world` |
| `chat/bidding` | capability | `bid.*` |
| `chat/counters` | capability | `counter.*` |
| `chat/progress` | capability | `agent.sendProgressUpdate` |
| `chat/moderation` | view | `user.ban` |
| `chat/memory` | view | `state.get` |
| `research/web` | capability | `web.search`, `web.extract` (Tavily) |
| `data/state` | capability | `state.get`, `state.list`, `state.propose` |
| `data/claims` | capability | `claim.*` |
| `automation/schedules` | capability | `schedule.*` |
| `automation/reflexes` | capability | `reflex.*` |
| `automation/routing` | capability | `rule.*` |
| `automation/observers` | capability | `observer.*` |
| `automation/stream` | capability | OBS scene, source, stream, hotkey-by-name and media-input tools of obs-mcp; `open-stream-pop` |
| `admin/tools` | capability | `tool.*` |
| `admin/compositions` | capability | `composition.*` |
| `admin/models` | capability | `model.*` |
| `admin/identity` | capability | `user.*`, `token.*` |
| `admin/diagnostics` | view | read-only: `tool.trace`, `tool.health`, `tool.metrics`, `tool.invocations`, `model.metrics`, `claim.event.status`, `claim.event.retrieve`, `reflex.stats`, `observer.metrics` |

The authoritative list is `toolNamespaces` in `architecture.yaml`.

## Tool names

| Tool | Advertised as | Example |
|---|---|---|
| `bit.*` | `<service>.<canonicalName>`, always | `utility.bit.health` |
| External tool mapped with `as:` | the `as:` name | `tavily-search` → `web.search` |
| Any other tool | its canonical name | `bid.create` |

The name is the same on root `/mcp` and on every namespace endpoint. A tool whose name another tool already has is refused when it is registered (`tool_registry.name_collision`). New tools are named `<noun>.<verb>`: lowercase, `_` between words, the noun being the thing acted on (`schedule.create`, `story.take_action`).

## Mapping a tool

```yaml
toolNamespaces:
  chat/bidding:
    kind: capability
    description: Run audience bidding sessions and read results
    audience: [chat]
    tools: ["utility:bid.*"]                    # <service>:<canonicalName glob>; * spans dots
  chat/moderation:
    kind: view
    description: Let a chat agent act on abusive users
    audience: [chat]
    tools: ["auth:user.ban"]                    # must also be in a capability
  research/web:
    kind: capability
    description: Search the web and extract page content
    audience: [chat, operator]
    tools:
      - { match: "tavily-web-search:tavily-search", as: web.search }   # external servers: object form only
```

Rules, checked by `npm run brat -- config validate`:

- The path uses lowercase segments of `a-z0-9-`; capabilities and views are at most 2 levels deep.
- A string entry names a service in `services`, or `composition`. An external server (anything else) must use `{match, as?}`.
- `as:` is only for external servers; a platform tool is renamed in its source.
- No entry may target `bit.*`.
- A pattern may not appear in two capabilities. A tool that matches two capabilities through different globs is sent to `unassigned` with reason `ambiguous`.
- Every view tool must be covered by a capability.

### Adding a tool

1. Name it `<noun>.<verb>` in its service (`this.registerTool('reminder.create', ...)`).
2. If an existing capability's glob already covers it (`utility:bid.*`), nothing else is needed.
3. Otherwise add it to one capability's `tools`, or add a capability (with a `group` parent if the top level is new).
4. Run `npm run brat -- config validate` and the golden test.

Until step 3 is deployed, the tool sits in `unassigned/<service>`: no consumer sees it, and tool-orchestrator refuses to run it.

### Calls to an unassigned tool

Since Sprint 384, tool-orchestrator refuses a tool whose only namespace is `unassigned/*`, whatever the caller's roles, on every path: an MCP client, `POST /v1/tools/:tool` (HTTP 403, used by reflexes) and a composition step. The error names the tool and says to map it. This also applies to a composition itself: `composition.register` stores a new one, but its result carries a `warning` until `composition:<name>` is in a capability's `tools`. Which callers may use a mapped tool is still decided by roles only.

### Adding a view

Add an entry with `kind: view`, a description, an audience and the tools, each already in a capability. Then add the path to the `TOOL_ORCHESTRATOR_NAMESPACES` of the consumers that need it.

The golden test `src/common/tool-namespaces/__tests__/golden.test.ts` resolves every staging registry row against the mapping. Update its expected table when you move a tool.

## Existing rows: `TOOL_NAMESPACE_SYNC`

A new row always gets the mapping's namespaces. For rows that already exist:

| Mode | Effect |
|---|---|
| `off` | Nothing |
| `report` (default) | At startup, logs each difference as `tool_registry.namespace_drift` with `actual` and `expected`; writes nothing |
| `apply` | At startup and when a row is rediscovered, rewrites each drifted row (`tool_registry.namespace_synced`) and publishes `internal.tool.updated.v2` for it, so llm-bot lists its tools again without a restart (Sprint 384) |

A row whose namespaces a person set (`namespaceAssignment: 'manual'`, sprint 380 editing) is never rewritten. Every run ends with `tool_registry.namespace_sync_complete`. If the mapping is missing or invalid, tool-orchestrator logs `tool_orchestrator.tool_namespaces_unavailable` (error) and maps nothing. Details: [environment variables](../reference/environment-variables.md#tool_namespace_sync).

## Consumer profiles

| Consumer | `TOOL_ORCHESTRATOR_NAMESPACES` | Tools | ~Tokens |
|---|---|---|---|
| llm-bot (chat) | `chat/creative,chat/story,chat/bidding,chat/counters,chat/memory,chat/progress` | 23 | 2,730 |
| + moderation (deliberate opt-in) | add `chat/moderation` | 24 | 2,845 |
| + web research | add `research/web` | 25 | 3,500 |
| Operator agent | `automation,data/state` | 23 | 6,000 |
| Admin agent | `admin` | 26 | 3,780 |
| Troubleshooting | `admin/diagnostics` | 9 | 935 |
| One Bit's control plane | `fleet/<service>` | 11 | 545 |

A namespace endpoint serves its whole subtree (`/mcp/admin` includes `admin/diagnostics`). llm-bot connects once per listed namespace and removes duplicates by name, so overlapping views cost nothing extra. Chat profiles list leaves, not `chat`: `chat` would include `chat/moderation`. Never include `unassigned` or `fleet` in a chat profile.

## The namespace table

`platform_tool_namespaces` describes namespaces: path, parent, display name, description, audience and kind. tool-orchestrator rebuilds it from the mapping at startup. A path still used by a registry row but no longer in the mapping is kept as kind `unlisted` and logged. Tool counts are not stored; admin-ui computes them from the registry.
