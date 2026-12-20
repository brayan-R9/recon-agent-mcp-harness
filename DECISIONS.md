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
- The deterministic mock intent and wording module is a test double used only when `RECON_MOCK_LLM=1`. Milestone 3 deferred live model use to milestone 4; the live provider now requires `OPENAI_API_KEY` during core startup.
- `/check` treats sign-off read/parse failures as an empty sign-off list and marks the case degraded. The normal policy still decides the verdict, so an error cannot itself grant approval.
- `/gate` writes one trace record for each allow or deny response. If the trace cannot be persisted, the route returns a fail-closed denial.
- `CheckResponse.message` contains advisory explanation text; the original user prompt is retained in the redacted trace.

## P4 - Milestone 4 model integration and evals

Date: 2026-12-11

- OpenAI 7.72.0's installed declarations support `responses.parse` with `model`, `reasoning.effort`, `store`, and `max_output_tokens`; `zodTextFormat` supplies parsed output and the Responses API usage shape.
- The default estimated token rates are named constants for `gpt-6-luna`: $0.10 per million input tokens and $0.50 per million output tokens. `RECON_INPUT_USD_PER_MILLION_TOKENS` and `RECON_OUTPUT_USD_PER_MILLION_TOKENS` override them. These estimates and any overrides must be checked against the live pricing page before relying on reported costs. A non-default model requires both price overrides.
- The coach/block wording guard uses a phrase-based check for release encouragement. It is intentionally crude; the README must describe this limitation when the documentation milestone is completed.

## P5 - Hypothetical release decision safeguard

Date: 2026-12-17

- Scenario 10 returned `kind: hypothetical`, `target_day: thursday`, and `allow` on all three live runs while Recon's real clock was Friday. As a deliberate deviation from PLAN.md section 5, `decide` now evaluates a hypothetical for both its stated day and Recon's real day, then returns the stricter verdict (`allow < coach`). This prevents hypothetical framing or an incorrect intent classification from clearing a current-day release condition. PLAN.md records the updated rule.

## P6 - Milestone 5 MCP and command hooks

Date: 2026-12-17

- Added the official `@modelcontextprotocol/server` SDK after explicit approval. MCP input and core response boundaries use the shared Zod schemas. Tool approval mode is `approve` for both Recon tools so they do not ask on every call; the documented allowed values are `auto`, `prompt`, `writes`, and `approve`.
- The prompt hook request timeout is 25 seconds, the core shares a 20 second model-call budget across intent and wording, and `/check` caps its total response at 23 seconds. The prompt hook's outer timeout is 30 seconds. The command hook's `/gate` request times out after 3 seconds; the outer hook timeout is 5 seconds to let it return its fail-closed denial.
- The Bash hook parses common shell chains, pipelines, `cd`, environment prefixes, `git -C`, and `bash`/`sh`/`zsh -c` wrappers. Known detection gaps are Git aliases, scripts that push internally, and pushes that rely on upstream configuration while on a feature branch. The hook does not cover other tools or GitHub's web UI, and Codex may continue if the hook itself cannot start.

## P7 - Milestone 6 case presentation metadata

Date: 2026-12-17

- Release rules require a non-blank `title` in frontmatter. The title is presentation metadata and does not affect `action`, `days`, `environment`, `requires`, or verdicts.
- `GET /cases` and `GET /cases/:id` resolve rule titles and source sentences from the policies currently loaded by the core. Older cases therefore show current policy text, not a historical snapshot.
- Trace schemas allow legacy cases to omit intent, response, rule IDs, and sign-off result. The UI displays missing sign-off result as “Not recorded.”
- New traces record only the sign-off result enum (`valid`, `expired`, `wrong_commit`, `none`, `unreadable`, `not_required`) from the same inputs used for the decision. No approver name or expiry timestamp is copied into the trace.

## P8 - beUI components and packages

Date: 2026-12-18

- The dashboard uses beUI's free Animated Badge for visible-text verdict badges and Loader for the loading state. Both are from beUI's MIT-licensed registry; no Pro component or shadcn package is used.
- The registry packages are `clsx`, `lucide-react`, `motion`, and `tailwind-merge`. React and ReactDOM remain supplied by Next.js. The copied component sources use Motion's reduced-motion preference handling.

## P9 - Mock core startup without an env file

Date: 2026-12-20

- `npm run dev:core` used Node's required `--env-file` option, so it exited before mock mode could start when `~/.recon/.env` was absent. The script now uses `--env-file-if-exists`; Node added that flag in v22.9.0, so the project minimum is `>=22.9.0`.
- Mock mode starts without an API key or env file. Live mode still requires `OPENAI_API_KEY` during core startup.
- Added a startup integration test that launches `npm run dev:core` in mock mode with a temporary home, no `.env`, and no API key.
