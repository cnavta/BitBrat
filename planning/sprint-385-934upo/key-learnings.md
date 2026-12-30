# Key Learnings – sprint-385-934upo

## Learning Records

### LEARN-001 – Copy the input, then override the owned fields
- Statement: A trust boundary that forwards a client's event should copy the event and override the fields it owns, and test that with a full event plus unknown fields.
- Kind: architecture
- Derived from: OBS-001
- Applies when: A service forwards an extensible contract and owns a small set of fields.
- Does not apply when: Unknown input must be rejected or removed for security.
- Recommended action: Compare output with input by deep equality, listing only the owned fields as differences.
- Confidence: high
- Tags: [event-contract, api-gateway, testing]
- Supersedes: none

### LEARN-002 – Prove that a deployed image contains the change
- Statement: Before trusting a runtime check, confirm that the running image contains the code under test, or show that the check fails on the old code.
- Kind: process
- Derived from: OBS-002
- Applies when: Images are built from a worktree or reuse a shared base image.
- Does not apply when: The build under test is mounted directly.
- Recommended action: Search the image for a string that exists only in the new code.
- Confidence: high
- Tags: [docker, worktree, validation]
- Supersedes: none
