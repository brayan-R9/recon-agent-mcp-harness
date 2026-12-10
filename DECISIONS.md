# Decisions

## P0 - Codex capability verification

Date: 2026-12-09

Verified using Codex desktop app on macOS.

- MCP server (ping): PASS
  - Response: pong
- UserPromptSubmit hook: PASS
  - Context marker: SPIKE-CONTEXT-OK
- PreToolUse hook: PASS
  - git push --dry-run blocked before execution
- HTTP integration: PASS
  - Denial reason included SPIKE-HTTP-OK

All four P0 requirements successfully verified.

## P1 - Milestone 1 test runner

Date: 2026-12-09

- Updated Vitest from 3.2.7 to 5.1.2 after `npm audit` reported two critical advisories through Vitest 3; the fixed tree reports zero vulnerabilities.
- The first Vitest 5 install omitted its optional macOS ARM64 Rolldown binding. A clean dependency reinstall restored the binding; typecheck and tests then passed.

## P2 - Milestone 2 policy and runtime choices

Date: 2026-12-09

- Release intents select a release rule by action. If a rule exists but does not apply to the intent environment or selected day, the verdict is `allow`, as in PLAN.md section 5; only `other` and `history` intents return `no_rule`. Missing release rules are a policy error.
- Release rules may omit or set `requires` to `null` for no sign-off requirement; `oncall_signoff` is the supported sign-off requirement.
- The `tsx` CLI tried to create a local IPC socket that the sandbox denied (`EPERM`). The sign-off command uses Node's `--import tsx` loader instead, which runs without that socket and supports the declared Node 22 range.
- The npm 11 dependency install again omitted Vitest's optional macOS binding. It was restored locally; the lockfile will retain the original Vitest optional package entries while adding the approved milestone dependencies.

## P3 - Milestone 3 HTTP API choices

Date: 2026-12-11

- Added Hono 4.13 for the core route layer. The service adapts Node's built-in HTTP server to Hono's Fetch API, so no separate Node server adapter dependency is needed.
- The deterministic mock intent and wording module is a test double used only when `RECON_MOCK_LLM=1`. Mock mode off returns service unavailable for `/check` and `/reply` until a real provider is added in a later milestone; no OpenAI import is present in this milestone.
- `/check` treats sign-off read/parse failures as an empty sign-off list and marks the case degraded. The normal policy still decides the verdict, so an error cannot itself grant approval.
- `/gate` writes one trace record for each allow or deny response. If the trace cannot be persisted, the route returns a fail-closed denial.
- `CheckResponse.message` contains advisory explanation text; the original user prompt is retained in the redacted trace.
