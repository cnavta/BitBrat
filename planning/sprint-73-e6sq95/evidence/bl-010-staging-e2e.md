# BL-010 staging E2E evidence (REQ-006)

- Overlay (untracked, worktree): `env/staging/llm-bot.yaml` + `TOOL_ORCHESTRATOR_NAMESPACES: utility,image-gen-mcp,domain,creative/image` (original kept at /tmp/s73/llm-bot.staging.yaml.orig).
- Deploy: `npm run brat -- bit deploy --all --loki --context staging` from the worktree (HEAD 95de5458), PATH ssh/scp wrappers (no multiplexing; 8/8 ssh, 3/3 scp test), stall watchdog. Start 2026-12-08T00:34:46Z, end 2026-12-08T00:46:52Z: "Deployment complete: 19 succeeded, 0 failed". One stall alert (121 s silent during image `npm ci`); containers checked at once, build continued. 27 containers after deploy, same set as before; bitbrat-base exits by design; promtail, nats-box, ollama have no healthcheck.

## llm-bot connections (container logs)
- `bit.mcp_client.connecting_namespaces`: 4 URLs `http://tool-orchestrator.bitbrat.local:3000/mcp/<ns>` (base URL form normalized, no nested /mcp).
- `bit.mcp_client.gateway_connected` once per namespace (attempt 3: tool-orchestrator was still starting; 12 `connect_error` 00:46:47.6-48.9Z, all before connect).
- `bit.mcp_client.namespaces_connected` {connected: [utility, image-gen-mcp, domain, creative/image], failed: [], totalTools: 38}; no `namespace_no_tools`.
- Sprint 72 lifecycle refresh after the stack came up: `bit.mcp_client.namespaces_refreshed` {ok: true, total: 38, added: 0, removed: 0, failed: []}.

## /_debug/mcp (inside llm-bot)
{"registryTotal":42,"servers":[{"name":"tool-orchestrator:utility","status":"connected","tools":25},{"name":"tool-orchestrator:image-gen-mcp","status":"connected","tools":12},{"name":"tool-orchestrator:domain","status":"connected","tools":1},{"name":"tool-orchestrator:creative/image","status":"connected","tools":1}]}
- registryTotal 42 = 38 MCP tools + 4 internal tools.

## Registry vs tool_registry (read-only psql)
- Expected ids (servable tools with a namespace equal to or below a configured one, named mcp:<namespaces joined by .>.<canonicalName>): 38.
- llm-bot ids (union over servers): 38. `diff`: identical.
- Shared tool on real data: `grockle` is listed by both tool-orchestrator:domain and tool-orchestrator:creative/image (1 + 1 server tools) and registered once.

## tool-orchestrator endpoints (inside the container, its own MCP_AUTH_TOKEN, value never printed)
```
/mcp                 noAuth 401, withAuth 200, tools/list 288
/mcp/utility         noAuth 401, withAuth 200, tools/list 25
/mcp/image-gen-mcp   noAuth 401, withAuth 200, tools/list 12
/mcp/domain          noAuth 401, withAuth 200, tools/list 1 (grockle)
/mcp/creative/image  noAuth 401, withAuth 200, tools/list 1 (grockle)
/mcp/Bad_NS          noAuth 401, withAuth 400
```
- Before the deploy (REQ-004 probe) /mcp/platform and /mcp/domain answered 500 "MCP request handler not available".
- `mcp_server.auth_failed` since deploy: 6, exactly the six unauthenticated probe requests (one per path). No `mcp.namespace_request_failed`/`no_handler_available`.

## Chat check
- `planning/sprint-71-ygjyxw/staging-chat-check.js --context staging` (workstation node reached the gateway this time), text "@BitBrat please use your counter tool to get the current value of the counter named sprint73-probe", correlationId 74d5b980-fc72-46de-a73b-656deb562797, accepted in 9986 ms.
- llm-bot: `llm_bot.tool_call.mcp_utility_counter_get` → success (308 ms); reply "The counter `sprint73-probe` is currently `0`. Key: `counter:global:global:sprint73-probe`"; `llm_bot.processed` status OK.
- tool-orchestrator: `mcp_server.tool_execution_via_namespace_endpoint` {toolId: mcp:counter.get, hasMeta: true, hasArgs: true} (the namespace route; this path logs hasArgs, not toolArgsKeys), then `tool_gateway.execute_mcp.success` serverName utility. The reply names the counter from the argument, so the argument reached the tool.
