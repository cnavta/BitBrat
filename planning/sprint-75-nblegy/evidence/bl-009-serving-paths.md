# BL-009 — Both serving paths register exactly the builder's plan

**Date**: 2026-12-11 · **Request**: REQ-007 · **Result**: done

## Production change (`src/apps/tool-orchestrator-service.ts`)
- `getMcpServer()` (root): calls `planAdvertisements` (scope root, cap `MCP_MAX_TOOLS_LIST`) and registers `plan.advertised` in order: registry tools, then own tools. No name, hash, cap or duplicate logic is left in the method. Handlers are unchanged. The `tools` capability is still declared from the registry-tool count, as before.
- `getMcpServerForNamespaces()`: calls `planAdvertisements` (scope namespace) and registers the plan. The `namespaces.length === 0` branch is removed; an empty list now throws (`requires at least one namespace`). Registration errors are still logged and swallowed on this path, and still thrown on root, as before.
- `setupNamespaceMcpRoutes()`: the unreachable `POST /mcp` handler is removed (the base class route answers `/mcp`; the BL-007 test "is served by the base class route" still passes). The wildcard handler refuses an empty namespace path (cannot arrive: `/mcp/*namespace` needs a segment).
- `prioritizeTools()` (only used by the removed branch) is removed.
- New private `logAdvertisementPlan()`: one debug event `mcp_server.tool_omitted` per omission per server build (`endpoint`, `toolId`, `reason`); `mcp_server.tool_name_abbreviated` (debug) and `mcp_server.tool_name_truncated` (warn) for shortened names. `mcp_server.tool_missing_canonical_name` (warn) is now the debug omission event with reason `missing-canonical-name`. No test or document referenced the old event names.
- Builder: added exported `sanitizeOwnToolName` (one sanitiser for the builder and the own-tool lookup).

## Test changes (each commented with TA 5.1 in the file)
| Test | Change | Why |
|---|---|---|
| BL-007 root: name with a space | now asserts the tool is **omitted** (was "registered as it is") | expected change 2 (`invalid-name`) |
| BL-007 namespace: name with a space | now asserts omitted | expected change 2 |
| BL-007 namespace: 128-character rule | now asserts `a.b.`+`d`x116+`_gi3kq5` and `a.g.e.`+`c`x100 (was 136 and 210 characters) | expected change 1 |
| `mcp-servable-tools`: "legacy /mcp (no namespace)" | replaced by "refuses an empty namespace list" | it called the removed unreachable branch |
| `mcp-own-tool-arguments`: "namespace endpoints forward the arguments" | fixture gets namespace `utility`, called with `['utility']` | it used the removed branch with an empty namespace list |

The last two are not among the "two expected differences" of the acceptance text; they follow directly from removing the branch the same bullet requires removing, and neither changes what a served endpoint does.

## Verification
| Check | Result |
|---|---|
| `npx jest src/apps/tool-orchestrator-service src/apps/__tests__ src/common/profiles src/common/mcp` | 74 suites passed, 12 skipped (as before), 966 tests passed, 0 failed |
| first run before test updates | exactly 5 failures, the five rows above |
| `npx tsc --noEmit -p .`, `npx eslint` on the changed files | clean |

Not deployed. Staging effect (BL-042) is **not yet checked**: namespace endpoints on staging now apply the 128-character rule and omit names with invalid characters, but the BL-001 probe recorded only tool counts (`/mcp/utility` 25, `/mcp/domain` 1, root 288), not the names. BL-034 (read-only staging preparation) will list the live names per endpoint and report any longer than 128 characters or with an invalid character; BL-019 compares the lists before and after the first deploy.
