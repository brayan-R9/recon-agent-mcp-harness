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
