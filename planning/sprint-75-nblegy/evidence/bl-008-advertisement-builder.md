# BL-008 — Advertisement builder module

**Date**: 2026-12-11 · **Request**: REQ-007 · **Result**: done

## What was added
- `src/apps/tool-orchestrator-service/modules/advertisement/advertisement-builder.ts` — pure functions, no I/O, no logger, no clock.
  - `toolNameHash(toolId)` — byte-for-byte the hash the service has always used (tests compare it with a copy of the old expression and with the values pinned in BL-007: `gi3kq5`, `1cgodf`).
  - `advertisedName(tool)` — `namespaced` / `abbreviated` / `truncated`, or `missing-canonical-name`; never longer than 128 characters.
  - `isValidAdvertisedName(name)` — `[A-Za-z0-9_\-./]+` (the wire characters tool-orchestrator allows; BL-009 uses it to omit `invalid-name` tools).
  - `selectForScope(tools, scope)` — root: admin, then all platform (`bit.*`) tools, then domain tools in the remaining room under `cap` (**today's order**; BL-027 changes it); namespace: all tools, uncapped.
  - `planAdvertisements({scope, registryTools, ownTools})` — registry tools first (first of a duplicate name wins), then own tools on root only, bare and sanitised; an own tool is skipped when a registry tool took its name or when a registry tool's **ID** equals its sanitised name (the existing quirk). Omissions carry `over-cap`, `duplicate-name`, `missing-canonical-name`, `invalid-name`.
- `modules/advertisement/__tests__/advertisement-builder.test.ts` — 38 tests.

## Not changed
Serving paths (`getMcpServer`, `getMcpServerForNamespaces`) are untouched in this item; BL-009 moves them onto the builder.

## Decision recorded
An over-cap tool is reported as `over-cap` only; its name is not checked (the cap is applied before names are built, as in today's `getMcpServer`). The explanation read (BL-011) reports exactly this plan.

## Verification
| Check | Result |
|---|---|
| `npx jest src/apps/tool-orchestrator-service/modules/advertisement` | 38 passed |
| `npx eslint src/apps/tool-orchestrator-service/modules/advertisement` | clean |
| `npx tsc --noEmit -p .` | clean |

Two first-run failures were mistakes in my own test expectations (a 127-character name under `nn` still truncates; the over-cap and name-rule cases had been mixed in one test); both tests were corrected, the builder was unchanged.
