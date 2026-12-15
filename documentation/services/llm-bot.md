# LLM Bot Service

The `llm-bot` service is the primary reasoning engine of the BitBrat Platform. It consumes enriched events, assembles complex prompts, and interacts with LLMs to generate assistant responses.

## Features

- **Prompt Assembly**: Uses a modular framework to build system prompts, identity, user context, and task instructions.
- **Personality Injection**: Dynamically applies assistant personalities based on event annotations.
- **User Context**: Enriches prompts with user-specific data (roles, status, etc.).
- **Behavioral Control Layer**: Normalizes `intent`, `tone`, and `risk` annotations into a `BehaviorProfile` that shapes prompting, gating, and tool access.
- **MCP Integration**: Uses the Model Context Protocol to interact with external tools (e.g., OBS, web search).
- **Adaptive Model Selection**: Selects between different models (e.g., GPT-4o, GPT-4o-mini) based on query complexity.
- **Memory Management**: Maintains short-term conversation history for contextual replies.
- **Prompt Logging**: Logs detailed interaction data, including prompts, tool calls, and usage metrics.

## Architecture

The service is a Node.js application built on the `BaseServer` framework.

- **Entry Point**: `src/apps/llm-bot-service.ts`
- **Core Logic**: `src/services/llm-bot/processor.ts`
- **Framework**: Vercel AI SDK (`ai` package) with OpenAI provider.

## Observability

### Prompt Logging

The service logs every LLM interaction to the database for audit, debugging, and analytics.

- **Storage Path (Database)**: `services/llm-bot/prompt_logs/{logId}` (collection or table depending on backend)
- **Fields**:
    - `correlationId`: Unique ID to trace the request across services.
    - `prompt`: The fully assembled prompt sent to the LLM (redacted).
    - `response`: The final response from the LLM (redacted).
    - `behaviorProfile`: Normalized behavioral signals and response strategy used for the request.
    - `model`: The name of the LLM model used (e.g., `gpt-4o`).
    - `personalityNames`: List of personalities applied to the request.
    - `toolCalls`: List of MCP tool calls made during the interaction (redacted).
    - `usage`: Token usage metrics:
        - `promptTokens`: Tokens in the input prompt.
        - `completionTokens`: Tokens in the generated completion.
        - `totalTokens`: Sum of prompt and completion tokens.
    - `createdAt`: Timestamp of the log entry.

## Configuration

Relevant environment variables for the LLM Bot service:

| Environment Variable | Default | Description |
|----------------------|---------|-------------|
| `OPENAI_MODEL` | `gpt-4o` | Primary model to use. |
| `OPENAI_API_KEY` | N/A | OpenAI API Key. |
| `PERSONALITY_ENABLED` | `true` | Enable personality injection. |
| `USER_CONTEXT_ENABLED` | `true` | Enable user context enrichment. |
| `FF_LLM_PROMPT_LOGGING` | `false` | Feature flag to enable prompt logging to database. |
| `LLM_BOT_MEMORY_MAX_MESSAGES` | `8` | Maximum messages to keep in short-term memory. |
| `LLM_BOT_MEMORY_MAX_CHARS` | `8000` | Maximum characters to keep in short-term memory. |
| `LLM_BOT_BEHAVIORAL_GUIDANCE_ENABLED` | `true` | Inject normalized intent/tone/risk guidance into prompt constraints and task framing. |
| `LLM_BOT_BEHAVIORAL_TOOL_FILTER_ENABLED` | `true` | Apply behavior-aware tool suppression on top of RBAC. |
| `LLM_BOT_BEHAVIORAL_GATING_ENABLED` | `true` | Enforce pre-generation gating for `SAFE_REFUSAL`, `NO_RESPONSE`, and `ESCALATE` cases. |
| `LLM_BOT_RISK_RESPONSE_MODE` | `refuse` | Controls medium-risk handling strategy (`refuse` or `safe-complete`). |
| `LLM_BOT_TONE_STYLE_ENABLED` | `true` | Allows tone-derived style guidance while preserving `risk > intent > tone` precedence. |
| `ENABLE_TOOL_ORCHESTRATOR` | `false` | `true`: get tools from tool-orchestrator. Otherwise from tool-gateway (`MCP_GATEWAY_URL`). |
| `TOOL_ORCHESTRATOR_URL` | `http://tool-orchestrator:3000/mcp` | tool-orchestrator base or `/mcp` URL. Anything below `/mcp` is dropped with a warn. |
| `TOOL_ORCHESTRATOR_NAMESPACES` | unset | Comma-delimited namespaces. When set, llm-bot connects to `/mcp/<namespace>` for each one instead of root `/mcp`. See [Tool provider connections](#tool-provider-connections). |
| `MCP_GATEWAY_CONNECT_RETRIES` / `MCP_GATEWAY_CONNECT_BACKOFF_MS` | `10` / `1000` | Startup connect attempts per provider connection and the first backoff (doubles, max 15 s). |

## Tool provider connections

llm-bot gets its MCP tools through `McpClientProfile` (`src/common/profiles/mcp-client-profile.ts`). With `ENABLE_TOOL_ORCHESTRATOR=true` it connects to tool-orchestrator in one of two modes.

| Mode | When | Connections | Tools |
|------|------|-------------|-------|
| Root (default) | `TOOL_ORCHESTRATOR_NAMESPACES` unset or blank | One server, `tool-orchestrator`, at `<base>/mcp` | Servable tools, capped by tool-orchestrator's `MCP_MAX_TOOLS_LIST` (default 200). Order (Sprint 75): admin tools, then domain tools, then platform (`bit.*`) tools, ascending by registry ID inside each group; the first `MCP_MAX_TOOLS_LIST` are served, so when the registry is larger than the cap it is the platform tools that are left out, not the domain tools. Before Sprint 75 it was admin, platform, domain |
| Namespaces (Sprint 73) | `TOOL_ORCHESTRATOR_NAMESPACES` set | One server per namespace, `tool-orchestrator:<namespace>`, at `<base>/mcp/<namespace>`, connected in parallel | Union of the namespaces' tools; a namespace includes its sub-namespaces (`platform` includes `platform/admin`). **No tool cap** |

**Namespace list rules** (`src/common/mcp/namespace-endpoints.ts`):

- Split on commas; entries are trimmed, stripped of leading and trailing `/`, lowercased and de-duplicated.
- A valid namespace matches `^[a-z0-9-]+(/[a-z0-9-]+)*$`. Invalid entries are dropped with `bit.mcp_client.namespace_rejected` (error).
- An entry covered by a listed parent is skipped (`platform/admin` when `platform` is listed), logged as `bit.mcp_client.namespace_collapsed`.
- **Fail closed**: if the variable is set but no valid entry remains, llm-bot opens **no** tool-orchestrator connection and logs `bit.mcp_client.namespaces_invalid` (error). It never falls back to root `/mcp`, and it keeps answering with its internal tools.
- With `ENABLE_TOOL_ORCHESTRATOR` not `true`, the variable is ignored with one `bit.mcp_client.namespaces_ignored` warn.

**Example**:
```yaml
# env/<context>/llm-bot.yaml
ENABLE_TOOL_ORCHESTRATOR: true
TOOL_ORCHESTRATOR_URL: http://tool-orchestrator:3030/mcp   # or http://tool-orchestrator:3030
TOOL_ORCHESTRATOR_NAMESPACES: platform,domain/creative
# → http://tool-orchestrator:3030/mcp/platform and http://tool-orchestrator:3030/mcp/domain/creative
```

**Behavior**:

| Situation | Behavior |
|-----------|----------|
| One namespace fails to connect | The others connect and serve tools. The failed one logs `bit.mcp_client.gateway_connect_failed` and stays configured; the MCP client manager's backoff and reconnect monitor keep retrying it. |
| A namespace matches no tools | It connects with zero tools and logs `bit.mcp_client.namespace_no_tools` (warn). Usually a typo. |
| The same tool is served by several namespaces | Most tools carry several namespaces, so this is normal. The tool is registered once (`mcp:<name>`). When one namespace drops it (disconnect, reconnect, refresh), it stays registered and is served by a remaining namespace; it is removed only when no connected namespace lists it. The same holds for resources and prompts. |
| Tool lifecycle refresh (Sprint 72) | `refreshTools()` re-lists every namespace in parallel. `ok` only if all succeeded; a failed namespace keeps its previous tools. The result carries per-server results in `servers`, and llm-bot logs `bit.mcp_client.namespaces_refreshed`. |
| Startup summary | `bit.mcp_client.namespaces_connected` lists connected and failed namespaces and the distinct tool count. |

**Trade-off**: namespace endpoints have no tool cap, so several broad namespaces can register more tools than root `/mcp` would (200 by default). Check `totalTools` in `bit.mcp_client.namespaces_connected` after enabling.

**Warning for large tool lists (Sprint 74)**: when a request offers the model more than [`LLM_TOOL_COUNT_WARN`](../reference/environment-variables.md#llm_tool_count_warn) tools (default 100; `0` = off), llm-bot logs `llm_bot.tool_count_above_threshold` (warn) with `toolCount` and `threshold`, once for each distinct tool list. No tool is dropped or reordered. tool-orchestrator has the matching warning per namespace endpoint ([`MCP_NAMESPACE_TOOL_COUNT_WARN`](../reference/environment-variables.md#mcp_namespace_tool_count_warn)).

**Diagnostics**: `GET /_debug/mcp` lists every server (`tool-orchestrator:<namespace>`) with status and tools; the `get_bot_status` tool reports the same. admin-ui reads this endpoint for the tool workbench's `consumer:llm-bot` configuration ("llm-bot as deployed", Sprint 75; [Tool Workbench](../guides/tool-workbench.md#reference-grammar)), so a change to its response shape needs the same change in `src/services/admin-ui/modules/tools/configurations.ts`.

**Requires**: tool-orchestrator with working namespace endpoints (Sprint 73 BL-012). They check `MCP_AUTH_TOKEN` like root `/mcp`; llm-bot sends `Authorization: Bearer $MCP_AUTH_TOKEN` on every connection.

## Tool input schemas

The parameters the LLM sees for a tool are the `inputSchema` from the MCP `tools/list` answer of the server that serves the tool. llm-bot reads no database for them.

| Item | Value |
|------|-------|
| Source of the schema | MCP `tools/list` (tool-orchestrator advertises a schema for every registry tool since Sprint 71) |
| Where | `LlmProfile.prepareToolsForLlm()` in `src/common/profiles/llm-profile.ts`, called once per request by `src/services/llm-bot/processor.ts` |
| Log line | `bit.llm.prepareToolsForLlm.complete` (info): `totalTools`, `withSchema`, `withoutSchema` |
| `withoutSchema` above 0 | Those tools arrived without a schema. Fix the server that advertises them |

Until Sprint 74 this step queried `platform_tool_registry` once or twice per tool on every request and preferred a stored schema. The ids it derived from the tool names did not match registry rows (staging, 2026-12-08: 0 of 168 lookups in 4 requests returned a schema), so the lookup was removed. The log events `bit.llm.prepareToolsForLlm.schema_injected`, `.schema_fallback`, `.fallback_to_dot_format`, `.schema_fetch_failed`, `.name_mapping_fallback`, `.store_initialized`, `.no_store` and `.init_failed` no longer occur.

## Behavioral policy notes

- Precedence is always `risk > intent > tone`; lower-priority signals never weaken a higher-priority safety outcome.
- High-risk traffic never enters normal model generation.
- Medium-risk traffic can produce a safe refusal/completion and always disables tools.
- `meta` intent may use only internal status tools when behavioral tool filtering is enabled.
