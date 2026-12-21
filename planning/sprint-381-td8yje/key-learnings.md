# Key Learnings – sprint-381-td8yje

## Learning Records

### LEARN-001 – Predict a registry rewrite offline before applying it

- Statement: Before switching a registry sync from report to apply, compute the expected drift offline from a backup and compare it row by row with the logged report.
- Kind: process
- Derived from: OBS-001; `evidence/bl-016-predict-drift.js`
- Applies when: A bulk rewrite of persisted rows is driven by new mapping code.
- Does not apply when: The rewrite is a no-op or the rows have no backup.
- Recommended action: Back up, deploy in report mode, diff against the prediction, then apply.
- Confidence: high
- Tags: [staging, registry, rollout]
- Supersedes: none

### LEARN-002 – Prove compositions end to end, with real tool replies

- Statement: A composition is only verified by calling it through the endpoint consumers use and checking its output; unit tests must use the constituent tools' real reply shapes.
- Kind: technical
- Derived from: OBS-002, OBS-003
- Applies when: Adding or changing a composition or the composition executor.
- Does not apply when: unknown
- Recommended action: Call the composition via `/mcp/<namespace>` on staging and check the step logs (`execution_succeeded`, steps executed).
- Confidence: high
- Tags: [compositions, testing, tool-orchestrator]
- Supersedes: none

### LEARN-003 – Restart tool consumers after a namespace rewrite

- Statement: The namespace sync does not notify connected MCP clients, so consumers such as llm-bot keep stale tool lists until restarted.
- Kind: tooling
- Derived from: OBS-005
- Applies when: `TOOL_NAMESPACE_SYNC=apply` rewrites rows, until FOLLOW-002 is done.
- Does not apply when: The sync publishes a tool event.
- Recommended action: Restart llm-bot (and other namespace consumers) after apply, then check `namespaces_connected` tool counts.
- Confidence: high
- Tags: [staging, namespaces, llm-bot]
- Supersedes: none

### LEARN-004 – Check a token by exit code only

- Statement: When checking a credential command, discard all its output (`cmd >/dev/null 2>&1; echo $?`); never pipe it.
- Kind: process
- Derived from: OBS-007
- Applies when: Any command that prints a secret on success.
- Does not apply when: none
- Recommended action: Use `gcloud auth print-access-token >/dev/null 2>&1; echo $?`.
- Confidence: high
- Tags: [secrets, shell]
- Supersedes: none

### LEARN-005 – After a staging deploy, check that every container is still up and scan for unset variables

- Statement: A successful `bit deploy` only means containers were started; check `docker ps -a` for exited containers and grep the deploy log for "variable is not set" before declaring a rollout good.
- Kind: process
- Derived from: OBS-008
- Applies when: Any staging deploy, especially from a worktree whose git-ignored overlays were copied from another checkout.
- Does not apply when: unknown
- Recommended action: Add both checks to the acceptance list; compare `env/staging/` and `.secure.staging/.env` (cmp only) across the checkout that last deployed each service.
- Confidence: high
- Tags: [staging, deploy, config]
- Supersedes: none
