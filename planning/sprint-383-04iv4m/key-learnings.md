# Key Learnings – sprint-383-04iv4m

## Learning Records

### LEARN-001 – Read a third-party API's licence before designing the data flow

- Statement: Check a third-party API's licence for data-location and automation limits before choosing where its data is processed.
- Kind: architecture
- Derived from: OBS-001, PART-001
- Applies when: Integrating an external API or SDK that exposes user data or can act for the user.
- Does not apply when: The data source is owned by the platform.
- Recommended action: Raise licence blockers with the human before writing the full design.
- Confidence: high
- Tags: [licensing, integration, planning]
- Supersedes: none

### LEARN-002 – State licence readings as interpretation

- Statement: A reading of licence text is an interpretation; quote the clause, name what is undefined, and check the claim against the technical docs.
- Kind: process
- Derived from: OBS-002
- Applies when: A brief or plan relies on licence or policy text.
- Does not apply when: The rights holder has given a written answer.
- Recommended action: Record the open question for the rights holder next to the interpretation.
- Confidence: high
- Tags: [licensing, documentation]
- Supersedes: none
