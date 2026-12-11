# BL-010 — Registry identity (`_meta`) on every advertised registry tool

**Date**: 2026-12-11 · **Request**: REQ-007 · **Result**: done

## Change
- `src/apps/tool-orchestrator-service.ts`: both `server.registerTool` calls for registry tools (root `getMcpServer`, namespace `getMcpServerForNamespaces`) pass `_meta: buildRegistryMeta(tool.id, entry.derivation)`, i.e. `{ 'bitbrat.ai/registry': { toolId, derivation } }`. `derivation` comes from the builder's plan entry, so it cannot differ from the name that was built. Own tools get no `_meta` yet (they have no registry rows until BL-029, TA 5.2/5.4).
- The SDK's `registerTool` config accepts `_meta?: Record<string, unknown>` (`@modelcontextprotocol/server` `McpServer.registerTool` declaration), and a real client received it (tests below).

## Tests
| File | Proves |
|---|---|
| `tool-orchestrator-service/__tests__/mcp-registry-identity.test.ts` (4) | Real SDK client over HTTP. Root: every fixture registry tool (namespaced, abbreviated, truncated with namespaces, truncated bare) carries `{toolId, derivation}` equal to what `advertisedName` returns for it; own `bit.*` tools carry no registry key. Namespace endpoints (`/mcp/utility`, `/mcp/alpha`, a long sub-namespace) carry the same. The same tool has the same assertion on root and on its namespace endpoint. |
| `common/mcp/__tests__/bridge-registry-meta.test.ts` (3) | `McpBridge.translateTool` returns the same tool with and without the `_meta` key, copies nothing of it, and ignores a malformed value. |

## Verification
| Check | Result |
|---|---|
| `npx jest src/apps/tool-orchestrator-service/__tests__ src/common/mcp` | 25 suites passed, 2 skipped, 257 tests passed |
| `npx jest src/apps src/common/mcp src/common/profiles src/services/llm-bot` (the existing llm-bot and MCP client suites, unchanged) | 123 suites passed, 17 skipped (as before), 1208 tests passed, 0 failed |
| `npx tsc --noEmit -p .`; `npx eslint` on changed files | clean |

Not deployed. Staging effect (BL-042): `tools/list` gains an extra `_meta` object per registry tool; the BL-001 probe showed 0 tools with `_meta` today. Payload grows by about 100 bytes per tool (about 30 KB on 288 root tools); root is capped by `MCP_MAX_TOOLS_LIST` for exactly this reason (Sprint 66), so BL-019 measures the root response size before and after.
