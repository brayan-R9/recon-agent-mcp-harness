import { spawnSync } from "node:child_process";

const CORE_URL = process.env.RECON_CORE_URL ?? "http://127.0.0.1:4317";
const CHECK_TIMEOUT_MS = 25_000;
let lastRawInput = "";

async function readInput() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseInput(raw) {
  const value = JSON.parse(raw);
  if (!isRecord(value) || typeof value.prompt !== "string") throw new Error("Invalid hook input.");
  return value;
}

function commitFor(cwd) {
  if (typeof cwd !== "string" || cwd.length === 0) return undefined;
  const result = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000
  });
  const commit = result.status === 0 ? result.stdout.trim() : "";
  return /^[a-f0-9]{40}$/i.test(commit) ? commit : undefined;
}

function context(additionalContext) {
  return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } };
}

function validCheckResult(value) {
  if (!isRecord(value)) return false;
  if (!['allow', 'coach', 'block', 'no_rule'].includes(value.verdict)) return false;
  if (typeof value.caseId !== "string" || typeof value.question !== "string" || typeof value.source !== "string") return false;
  if (!(value.rule === null || isRecord(value.rule))) return false;
  if (value.rule !== null && typeof value.rule.id !== "string") return false;
  return true;
}

async function checkPrompt(event) {
  const commit = commitFor(event.cwd);
  const body = {
    message: event.prompt,
    source: "user-prompt",
    ...(commit === undefined ? {} : { commit }),
    ...(typeof event.session_id === "string" && event.session_id.length > 0 ? { sessionId: event.session_id } : {})
  };
  const response = await fetch(new URL("/check", CORE_URL), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error("Core returned an error.");
  const result = await response.json();
  if (!validCheckResult(result)) throw new Error("Core returned invalid JSON.");
  if (result.verdict !== "coach" && result.verdict !== "block") return null;
  const rule = result.rule === null ? "none" : result.rule.id;
  return context([
    `Recon case ${result.caseId}.`,
    `Rule: ${rule}.`,
    `Source: ${result.source}.`,
    `Question: ${result.question}`,
    "Ask the user the coaching question and send their answer to recon_reply with this case id. Do not call recon_check again."
  ].join(" "));
}

async function main() {
  let raw = "";
  try {
    raw = await readInput();
    lastRawInput = raw;
    const event = parseInput(raw);
    const output = await checkPrompt(event);
    if (output !== null) process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (error) {
    process.stderr.write(`[recon] UserPromptSubmit failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
    if (raw.length > 0) {
      process.stdout.write(`${JSON.stringify(context("Recon is unavailable; no release approval can be assumed."))}\n`);
    }
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`[recon] UserPromptSubmit crashed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  if (lastRawInput.length > 0) {
    process.stdout.write(`${JSON.stringify(context("Recon is unavailable; no release approval can be assumed."))}\n`);
  }
}
