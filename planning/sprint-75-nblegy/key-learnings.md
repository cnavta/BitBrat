# Key Learnings: sprint-75-nblegy

## Learning Records

### LEARN-001 – Name Log Fields So the Shared Logger Does Not Mask Them

- Statement: BitBrat's shared logger masks the value of any key that contains "auth", "key", "token", "secret", "password", "authorization" or "cookie", whatever the value is.
- Kind: technical
- Derived from: OBS-002, FOLLOW-005, commit dc23ebc1
- Applies when: adding fields to startup or diagnostic logs in any Bit that uses `src/common/logging.ts`.
- Does not apply when: the value really is a secret; masking is then wanted.
- Recommended action: choose key names without those words for non-secret fields, and test a redacted view with `redactSecrets(view)` equal to `view`.
- Confidence: high
- Tags: [logging, diagnostics, naming]
- Supersedes: none

### LEARN-002 – Read the Code Before a Requested Data Repair

- Statement: when a staging read fails and a data repair is proposed, reading the code path first can show that the repair would not help and that the defect is in shared code.
- Kind: process
- Derived from: OBS-003, REQ-018 to REQ-020
- Applies when: a staging failure looks like bad data in a store that has more than one backend (Firestore and Postgres).
- Does not apply when: the data is clearly corrupt and the code path has been tested against that backend.
- Recommended action: trace the read path against the actual table columns before writing to shared staging data.
- Confidence: medium
- Tags: [staging, persistence, debugging]
- Supersedes: none

### LEARN-003 – Worked Examples in Docs Need Observed Facts

- Statement: figures and outcomes in guide examples must be copied from observed output, not inferred from summary counts.
- Kind: process
- Derived from: OBS-004
- Applies when: writing documentation that shows a concrete result from a live system.
- Does not apply when: the example is explicitly hypothetical.
- Recommended action: cite the evidence file or command for each claim in a worked example, and recheck it against the live page in the next browser walk.
- Confidence: high
- Tags: [documentation, evidence]
- Supersedes: none

### LEARN-004 – Services Named in Other Services' Settings Need Stable Ports

- Statement: PortManager keeps current host ports only for single-service deploys. An `--all` deploy can move a service whose URL is written into another service's settings.
- Kind: tooling
- Derived from: OBS-005, FOLLOW-001, D-22
- Applies when: a service's public URL appears in an overlay (OAuth hand-back URLs, public URLs).
- Does not apply when: the port is pinned with `<SERVICE>_HOST_PORT`, or nothing refers to the URL.
- Recommended action: pin the port, or redeploy such services one at a time, and check the URL after any `--all` deploy.
- Confidence: high
- Tags: [deployment, ports, staging]
- Supersedes: none

### LEARN-005 – Validation Scripts Must Keep Failure Output

- Statement: a validation script that deletes its logs on exit loses the evidence of one-off failures.
- Kind: tooling
- Derived from: OBS-006, commit 9e713abb
- Applies when: writing or changing `validate_deliverable.sh` or similar wrappers.
- Does not apply when: the output is already streamed to the console in full.
- Recommended action: print the failing test blocks (or keep the log) before cleanup.
- Confidence: high
- Tags: [validation, testing, flaky-tests]
- Supersedes: none

### LEARN-006 – Settings Unlocked by a Human Step Belong in That Step

- Statement: when the LLM prepares settings that wait on a human action (such as adding a secret), the hand-off must include enabling them, or the human's deploy changes nothing.
- Kind: collaboration
- Derived from: PART-003, REQ-030
- Applies when: overlay keys are left commented until a secret or a registration exists.
- Does not apply when: the human manages the overlay themself.
- Recommended action: list "uncomment X, Y, Z" next to the human's step, or enable them as soon as the human reports the step done, before the deploy.
- Confidence: medium
- Tags: [handoff, configuration, staging]
- Supersedes: none
