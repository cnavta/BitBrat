# Key Learnings – sprint-384-kmvcr4

## Learning Records

### LEARN-001 – `unassigned/*` now blocks execution, including new compositions

- Statement: since this sprint, tool-orchestrator refuses any tool whose only namespace is `unassigned/<origin>` on every path. A newly registered composition starts there and cannot be called until `architecture.yaml` maps `composition:<name>`.
- Kind: architecture
- Derived from: OBS-003; BL-002
- Applies when: registering a composition, adding a Bit's tools, or narrowing a namespace pattern.
- Does not apply when: a person assigned the row's namespaces by hand (`namespaceAssignment: 'manual'`).
- Recommended action: map the tool first; read the `warning` in the `composition.register` result.
- Confidence: high
- Tags: [tool-namespaces, compositions, tool-orchestrator]
- Supersedes: sprint-382-p20ryw LEARN-003

### LEARN-002 – Read the caller through `readMcpCallerContext`

- Statement: an MCP handler finds the caller in request `_meta`, then in headers; base-class Bits now get it as `userId`, `userRoles`, `correlationId` and `sessionId` in the handler's extra argument.
- Kind: technical
- Derived from: OBS-002; BL-022
- Applies when: a tool, resource or prompt handler needs to know who is calling.
- Does not apply when: the service overrides `getMcpServer()` and builds its own context.
- Recommended action: use these fields, and never accept the user from tool arguments.
- Confidence: high
- Tags: [mcp, base-server, identity]
- Supersedes: none

### LEARN-003 – A dependency on an item that only staging can close splits the rollout

- Statement: the backlog rules let work start only when its dependencies are `done`; if a dependency closes on staging, "all code first, one rollout" is impossible for the dependent item.
- Kind: process
- Derived from: OBS-004
- Applies when: planning one grouped rollout for several items.
- Does not apply when: every item in the group is independent.
- Recommended action: plan two rollouts, or split the dependency into a code item and a staging item.
- Confidence: high
- Tags: [planning, backlog, staging]
- Supersedes: none

### LEARN-004 – Use Loki, not `docker logs`, for staging evidence

- Statement: `docker logs --since` on tool-orchestrator can take longer than 40 s, and a container's logs vanish when it is recreated; narrow Loki queries return in seconds and keep the history.
- Kind: tooling
- Derived from: OBS-005; `evidence/loki.sh`
- Applies when: collecting evidence by correlation ID on staging.
- Does not apply when: reading the first seconds after a deploy, because promtail can lag.
- Recommended action: `evidence/loki.sh '<LogQL>' <start> <end>`.
- Confidence: high
- Tags: [staging, loki, evidence]
- Supersedes: none

### LEARN-005 – Prove a versioned change with versions that differ in what is checked

- Statement: a check that registers two versions passes even with a stale cache when the versions share the cached field; the second version must differ in it (here, the tools its steps call).
- Kind: technical
- Derived from: OBS-007; BL-001
- Applies when: testing re-registration, cache invalidation or upgrades.
- Does not apply when: the value is never cached.
- Recommended action: run the new version immediately after registering it, with different steps.
- Confidence: high
- Tags: [testing, cache, compositions]
- Supersedes: none
