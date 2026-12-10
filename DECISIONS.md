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
