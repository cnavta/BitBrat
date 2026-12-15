# BL-037: Remaining Deploys and Serving Paths on Staging

Observed 2026-12-15 (REQ-033). All checks were read-only except the one approved `@BitBrat` chat check.

## Deployed code is the final code

| Container | Started (UTC) |
|---|---|
| tool-orchestrator | 2026-12-14 22:43:21 |
| llm-bot | 2026-12-14 22:43:24 |
| admin-ui | 2026-12-14 23:07:15 |
| oauth-flow | 2026-12-14 23:07:24 |

- `git diff --stat dc23ebc1 HEAD -- src web tools` is empty.
- admin-ui logs `providerSignIn`, the name introduced in dc23ebc1, so admin-ui runs dc23ebc1 or later.
- The 22:43 deploy was made from the sprint branch after the last change to tool-orchestrator, llm-bot or oauth-flow code. The human deployed both times (REQ-030, REQ-032).
- No further deploy was needed. BL-027 to BL-031 are all on staging.

## Tool-argument check (one approved chat)

The check went through the dev MCP `message.send` (context staging) because `tool-args-check.js` has no token in the worktree (see BL-042). It used the script's default text: `@BitBrat please use your counter tool to get the current value of the counter named staging-check-probe`.

- correlationId: `fed3362fc63f3474dd595f7339bd0044`.
- tool-orchestrator, 14:21:33.143Z: `tool.invocation` for `mcp:counter.get`, status success, 70 ms. `inputPreview` was `{"key":"","name":"staging-check-probe","scopeType":"global","scopeValue":"global"}`, so the arguments arrived. The output was value 0.
- llm-bot: `generate_text.finish` with `toolCalls: 1`.
- The debug-level `toolArgsKeys` line is not logged at staging's log level. As in BL-042, `inputPreview` is the evidence instead.

## tools/list with `_meta`

This is the BL-001/BL-042 probe. It was run inside tool-orchestrator with the container's own token, which was never printed. The file was copied in, run and removed, and its removal was checked both in the container and on the host.

| Endpoint | BL-042 | now | `bit.*` | other | with `_meta` |
|---|---|---|---|---|---|
| `/mcp` (root) | 289 | 289 | 215 | 74 | 289 |
| `/mcp/utility` | 25 | 25 | 11 | 14 | 25 |
| `/mcp/domain` | 1 | 1 | 0 | 1 | 1 |

`mcp_server.root_cap_applied` is not expected: the cap is not binding on staging.

## Own-tool rows (BL-029) and llm-bot

- `platform_tool_registry`: 289 rows, of which 30 are `internal:tool-orchestrator/*`. Same as BL-042.
- llm-bot `GET /_debug/mcp`, all `sse`:

| Server | State | Tools |
|---|---|---|
| `tool-orchestrator:utility` | connected | 25 |
| `tool-orchestrator:image-gen-mcp` | connected | 12 |
| `tool-orchestrator:domain` | connected | 1 |
| `tool-orchestrator:creative/image` | connected | 1 |

These are the same four servers as BL-042. BL-001 named only the first two, which match.

- Agent token row `1cbffb64…`: permissions `["tool:inspect"]`. No token value was selected.
