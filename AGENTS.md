# Instructions for coding agents

You are building Recon. `PLAN.md` is the specification. Read the relevant sections before changing code.

## How to work
- One milestone from PLAN.md section 11 at a time. Do not start the next one.
- Before editing, say in a few lines which files you will change and how you will check it.
- Write or update tests with the code. For a bug, write a failing test first.
- Finish by running the checks and showing their real output. If something was not run, say so.
- If the plan is wrong or a library behaves differently, stop and explain. Record the choice in `DECISIONS.md`.
- Check library APIs against the installed type definitions. Do not guess from memory.
- Keep it small. No new dependency, service, database or framework without asking.
- Do not commit or push. The human does that.

## Commands (create these in milestone 1 and keep them working)
- `npm run typecheck`
- `npm test` (no network; sets `RECON_MOCK_LLM=1`)
- `npm run dev:core`, `npm run dev:web`
- `npm run eval` (live model, costs money; ask first)
- `npm run signoff -- --commit <sha> --by <name> --hours <n>` (run by a human only)

## Rules that must not be broken
1. Code decides verdicts. The model only reads intent and writes explanations.
2. `/gate` and `decide` never call the model. `decide` does no I/O.
3. Actions and commands use Recon's clock, never a date from the conversation.
4. Approval comes only from a valid record. No route, tool or script reachable by the demo agent may create one.
5. A gated command with any error or timeout is denied.
6. The API key is read only by the core service, from `~/.recon/.env`. Never print, log, commit or send it to the browser.
7. Redact secrets before model calls and logs. Use `store: false`.
8. No matching rule means saying so, never inventing one.
9. The MCP server logs to stderr only.
10. Tests never call the real API.

## Style
- TypeScript strict. Validate every boundary with zod (HTTP, MCP input, model output, policy frontmatter, sign-off file). Hooks check their input by hand (no dependencies).
- Small, plainly named functions. Comments explain why.
- Never weaken or delete a test to make it pass.
