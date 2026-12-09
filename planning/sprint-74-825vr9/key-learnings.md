# Key Learnings – sprint-74-825vr9

## Learning Records

### LEARN-001 – Check interactive credentials before asking for a deploy confirmation

- Statement: Every credential a confirmed step needs must be tested non-interactively before the human is asked to confirm, and a failing one is named in the question.
- Kind: process
- Derived from: OBS-008, PART-002; BL-018 history
- Applies when: a step depends on a token that can expire and can only be renewed interactively (for staging: `gcloud auth print-access-token`, used by the pre-deploy hook).
- Does not apply when: the step uses only credentials that are files or long-lived keys already verified in the session.
- Recommended action: run `gcloud auth print-access-token >/dev/null; echo $?` during preparation, before the confirmation question; if it fails, ask for the sign-in in the same question.
- Confidence: high
- Tags: [staging, deploy, credentials, confirmation]
- Supersedes: none

### LEARN-002 – Chain a commit to the check it reports

- Statement: A commit whose message reports a check must run only if that check succeeded, and the message is written from the check's output.
- Kind: process
- Derived from: OBS-003; commits `bb7c71d6`, `a33ea5c4`
- Applies when: a commit message contains a validation statement, or generated text (YAML, JSON) is written by a helper.
- Does not apply when: the commit carries no validation claim.
- Recommended action: `check && git commit …` in one command; escape backslashes and quotes in any helper that writes quoted YAML; parse the file after every write.
- Confidence: high
- Tags: [git, yaml, validation, honesty]
- Supersedes: none

### LEARN-003 – Compare the branch point with main at sprint start

- Statement: A sprint branch can contain main and still carry older files; a file-level diff against `origin/main` at sprint start shows it.
- Kind: process
- Derived from: OBS-001, PART-003; BL-001, BL-020
- Applies when: the sprint worktree was created from a branch other than `origin/main`, or from a merge commit.
- Does not apply when: the branch point is the `origin/main` commit itself.
- Recommended action: run `git diff --stat origin/main <branch point>` in the baseline item and put any difference to the human with the "restore on the branch" option.
- Confidence: high
- Tags: [git, baseline, planning]
- Supersedes: none

### LEARN-004 – A log field is evidence only with the request id on the same line

- Statement: A field added to prove something about one request is usable only if the same log line carries that request's correlationId.
- Kind: technical
- Derived from: OBS-004; BL-010, BL-011
- Applies when: adding or relying on a log field for end-to-end verification.
- Does not apply when: the field is an aggregate (counts, startup settings).
- Recommended action: write the log query for one correlationId before closing the item, and run it against a deployed system or a real-client test.
- Confidence: high
- Tags: [logging, observability, mcp, verification]
- Supersedes: none

### LEARN-005 – Give a client's failure path one test on a real socket

- Statement: Connection-failure handling in an event-emitter based client is verified only by a test that makes a real connection fail.
- Kind: technical
- Derived from: OBS-005; `api-gateway-client.connect-failure.test.ts`
- Applies when: a client wraps a WebSocket or another emitter and re-emits its errors.
- Does not apply when: the transport is fully synchronous or already covered by a real-socket test.
- Recommended action: connect to a closed local port in a test and assert that the promise rejects and the process stays alive; emit `error` only when a listener is attached.
- Confidence: high
- Tags: [testing, websocket, node, error-handling]
- Supersedes: none

### LEARN-006 – Tests that call real handlers get a temporary root

- Statement: A test that calls a handler which writes below the repository root must inject a temporary root, and its cleanup must only remove what it created.
- Kind: technical
- Derived from: OBS-006; BL-013
- Applies when: a handler provisions, scaffolds or rewrites files, or a suite has a "clean up everything" step.
- Does not apply when: the handler is pure or its writes are already redirected.
- Recommended action: add a setter or constructor seam for the manager, create the root with `mkdtemp`, and compare the tree before and after two full runs.
- Confidence: high
- Tags: [testing, isolation, agent-dev, jest]
- Supersedes: none

### LEARN-007 – Prefer a type to a lint rule for argument order

- Statement: A narrow interface for a logger's call shape makes the compiler reject a wrong argument order; a source scan covers only what it is pointed at.
- Kind: technical
- Derived from: OBS-007; BL-008
- Applies when: a module takes a logger typed as a broader third-party interface than the platform's.
- Does not apply when: the call sites are in plain JavaScript or deliberately use the third-party logger.
- Recommended action: declare the logger as `(message: string, context?: object)` in module dependencies, remove casts at the wiring point, and keep one source guard for untyped paths.
- Confidence: medium
- Tags: [typescript, logging, guards]
- Supersedes: none

### LEARN-008 – Show that a new test fails without the change

- Statement: A test counts as evidence for a fix after it has failed once on the pre-change code or on a compiling mutation of the new code.
- Kind: process
- Derived from: OBS-002; BL-003 to BL-013
- Applies when: a backlog item's acceptance names a behaviour change.
- Does not apply when: the test documents unchanged behaviour (say so in the evidence).
- Recommended action: keep a scripted backup, run the test against the old code, restore and verify the restore byte for byte; record "n of m fail".
- Confidence: high
- Tags: [testing, mutation, evidence]
- Supersedes: none

### LEARN-009 – Derive an assertion from the target system, not from the code's output

- Statement: An assertion about a value that an external system consumes must state what that system needs; copying the value the code currently produces turns the test into a record of the defect.
- Kind: technical
- Derived from: OBS-010; commit `0560b2da`
- Applies when: a test checks generated configuration for Docker, compose, SQL or another external consumer, especially with a recording runner in place of the consumer.
- Does not apply when: the consumer is exercised for real in the same test.
- Recommended action: for each asserted value, name its source in the consumer's terms (here: the Docker network name declared in the context's compose file), and add one case that reads the repository's real configuration file.
- Confidence: high
- Tags: [testing, docker-compose, assertions, deploy]
- Supersedes: none

### LEARN-010 – A deploy path is done after one real run on the target

- Statement: A change to a deploy path is verified only by running that path once against the real target; each recorded-command test covers the defects already known.
- Kind: process
- Derived from: OBS-010, OBS-011; BL-004, BL-018 S3
- Applies when: a fix touches remote deploy commands, compose generation or file transfer.
- Does not apply when: the path cannot reach a shared environment without a confirmation that is not available; then the item is closed as "unit level" and the real run stays an explicit open scenario.
- Recommended action: plan the real run as its own confirmed step, compare every container's start time before and after, and keep the fix-and-retry inside the same confirmed effect.
- Confidence: high
- Tags: [deploy, staging, verification, brat]
- Supersedes: none

### LEARN-011 – Capture the output when someone else runs a planned step

- Statement: When the human runs a step of the validation plan, its output must be captured at that moment; what can be reconstructed later is only the resulting state.
- Kind: collaboration
- Derived from: OBS-012, PART-004; REQ-005
- Applies when: a planned measurement (duration, result line, phase timing) depends on a command's own output.
- Does not apply when: only the end state matters and can be read afterwards.
- Recommended action: give the human the exact command with `2>&1 | tee <evidence path>`; afterwards verify the deployed state by checksums and container contents before running dependent steps.
- Confidence: medium
- Tags: [staging, evidence, handoff]
- Supersedes: none
