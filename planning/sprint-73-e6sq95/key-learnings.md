# Key Learnings – sprint-73-e6sq95

## Learning Records

### LEARN-001 – Probe a server endpoint before planning client work against it

- Statement: A client feature that depends on an existing server endpoint needs one live request to that endpoint during planning; route registration in code does not prove the endpoint serves requests.
- Kind: process
- Derived from: OBS-001, PART-001; REQ-004 staging probe, REQ-005
- Applies when: a sprint builds a client for an endpoint that no client has used before, or whose handler path has never been exercised in tests.
- Does not apply when: the endpoint already has passing tests with a real client, or production traffic already uses it.
- Recommended action: during planning, send one read-only request (for MCP: `initialize`) to the endpoint on the target environment and record the status in the plan's baseline table.
- Confidence: high
- Tags: [planning, mcp, staging, verification]
- Supersedes: none

### LEARN-002 – Several MCP connections to one aggregator share registry ids

- Statement: When one MCP client connects to several endpoints of the same aggregator, the same tool, resource and prompt ids arrive from several servers, so removal on behalf of one server must check the others and re-point the entry.
- Kind: architecture
- Derived from: OBS-002; BL-003, `client-manager-shared-ownership.test.ts`
- Applies when: an `McpClientManager` (or any registry fed by several MCP servers) holds connections whose tool sets can overlap.
- Does not apply when: every server's tool names are distinct by construction (for example server-qualified ids).
- Recommended action: keep per-server copies of registered items and release ids through one helper that re-registers from a remaining owner; test disconnect, refresh and re-discovery paths with two real servers.
- Confidence: high
- Tags: [mcp, registry, ownership]
- Supersedes: none

### LEARN-003 – Assert outcomes, not instantaneous states, next to real timers

- Statement: A test that runs real short timers (reconnect backoff) must not assert a momentary status, because under full-suite load the timer can fire before the assertion.
- Kind: technical
- Derived from: OBS-004; commit `95de5458`
- Applies when: tests use real `setTimeout` reconnects or retries with delays of a few hundred milliseconds or less.
- Does not apply when: tests use fake timers or wait for an explicit event.
- Recommended action: assert the durable outcome (never connected, retried N times, tools present) and run any new timer-based test in a full-suite run at least twice before handoff.
- Confidence: medium
- Tags: [testing, flaky-tests, timers]
- Supersedes: none

### LEARN-004 – Read live namespace values before choosing them

- Statement: Tool namespaces on a live system can differ from the hierarchy the code's auto-assignment suggests; staging uses origin-Bit names.
- Kind: tooling
- Derived from: OBS-006; REQ-004 read-only registry query
- Applies when: choosing `TOOL_ORCHESTRATOR_NAMESPACES` values or writing namespace examples for an environment.
- Does not apply when: the registry was seeded with the documented hierarchy.
- Recommended action: query `platform_tool_registry` namespaces (read-only) and pick from the actual values; compare the client's tool ids with the same query after rollout.
- Confidence: high
- Tags: [staging, namespaces, tool-registry]
- Supersedes: none
