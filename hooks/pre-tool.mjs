import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const CORE_URL = process.env.RECON_CORE_URL ?? "http://127.0.0.1:4317";
const GATE_TIMEOUT_MS = 3_000;
let lastRawInput = "";
let lastCommandWasGated = false;

function hasGitAndPush(text) {
  return /\bgit\b/i.test(text) && /\bpush\b/i.test(text);
}

function looksLikeGateText(text) {
  return /\bgit\b[\s\S]*\bpush\b|\bpush\b[\s\S]*\bgit\b|\bgh\b[\s\S]*\bpr\b[\s\S]*\bmerge\b/i.test(text);
}

async function readInput() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitShell(text) {
  const parts = [];
  let word = "";
  let quote = "";
  let escaped = false;
  const flush = () => { if (word !== "") { parts.push(word); word = ""; } };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (escaped) { word += char; escaped = false; continue; }
    if (quote !== "'" && char === "\\") { escaped = true; continue; }
    if (quote !== "" && char === quote) { quote = ""; continue; }
    if (quote === "" && (char === "'" || char === '"')) { quote = char; continue; }
    if (quote === "" && (char === " " || char === "\t" || char === "\r")) { flush(); continue; }
    if (quote === "" && char === "\n") { flush(); parts.push(";"); continue; }
    if (quote === "") {
      const two = text.slice(i, i + 2);
      if (["&&", "||", "|&"].includes(two)) { flush(); parts.push(two); i += 1; continue; }
      if (char === ";" || char === "|") { flush(); parts.push(char); continue; }
    }
    word += char;
  }
  if (escaped) word += "\\";
  flush();
  return { tokens: parts, ambiguous: quote !== "" || escaped };
}

function currentBranch(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000 }).trim();
  } catch { return null; }
}

function resolveCommit(cwd, ref) {
  try {
    const value = execFileSync("git", ["-C", cwd, "rev-parse", "--verify", `${ref}^{commit}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000 }).trim();
    return /^[a-f0-9]{40}$/i.test(value) ? value : null;
  } catch { return null; }
}

function gitSubcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const item = args[i];
    if (item === "-C" || item === "--git-dir" || item === "--work-tree" || item === "--namespace" || item === "-c") { i += 1; continue; }
    if (item.startsWith("--git-dir=") || item.startsWith("--work-tree=") || item.startsWith("-c")) continue;
    if (item.startsWith("-")) continue;
    return item;
  }
  return null;
}

function pushCandidate(args, cwd, rawCommand) {
  let dir = cwd;
  const gitArgs = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-C" && args[i + 1]) { dir = resolve(dir, args[++i]); continue; }
    if (args[i] === "--git-dir" || args[i] === "--work-tree") { i += 1; continue; }
    gitArgs.push(args[i]);
  }
  if (gitArgs[0] !== "push") return null;
  const flags = new Set();
  const positional = [];
  for (const item of gitArgs.slice(1)) {
    if (item === "--") continue;
    if (item.startsWith("-")) {
      flags.add(item);
      continue;
    }
    positional.push(item);
  }

  const branch = currentBranch(dir);
  const allBranches = flags.has("--all") || flags.has("--mirror");
  if (allBranches) {
    if (resolveCommit(dir, "refs/heads/main") === null) return null;
    return { command: rawCommand, commit: resolveCommit(dir, "refs/heads/main") };
  }
  const refspecs = positional.slice(positional.length > 1 ? 1 : 0);
  if (refspecs.length === 0) {
    if (branch !== "main") return null;
    return { command: rawCommand, commit: resolveCommit(dir, "HEAD") };
  }
  let gatedCommit = null;
  for (const rawRefspec of refspecs) {
    const refspec = rawRefspec.replace(/^[+^]/, "");
    const colon = refspec.indexOf(":");
    const source = colon < 0 ? refspec : refspec.slice(0, colon);
    const destination = colon < 0 ? refspec : refspec.slice(colon + 1);
    const destinationBranch = (destination || source).replace(/^refs\/heads\//, "");
    if (destinationBranch !== "main" && !(destinationBranch === "HEAD" && branch === "main")) continue;
    const sourceRef = source || "";
    gatedCommit = sourceRef.length === 0 ? null : resolveCommit(dir, sourceRef === "HEAD" ? "HEAD" : sourceRef);
    return { command: rawCommand, commit: gatedCommit };
  }
  return null;
}

function commandCandidates(text, initialCwd) {
  const parsed = splitShell(text);
  const candidates = [];
  let cwd = initialCwd;
  let args = [];
  let ambiguous = parsed.ambiguous;
  const examine = (parts, activeCwd, depth = 0) => {
    if (depth > 4) return;
    let localCwd = activeCwd;
    let command = [];
    const run = () => {
      if (command.length === 0) return;
      let words = command;
      command = [];
      while (words[0] === "env") {
        words = words.slice(1);
        while (words.length > 0 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || ["-i", "--ignore-environment"].includes(words[0]))) words = words.slice(1);
      }
      if (["bash", "sh", "zsh"].includes(words[0])) {
        const cIndex = words.findIndex((word, index) => index > 0 && word.startsWith("-") && !word.startsWith("--") && word.slice(1).includes("c"));
        if (cIndex >= 0 && words[cIndex + 1]) { examine(splitShell(words[cIndex + 1]).tokens, localCwd, depth + 1); return; }
      }
      if (words[0] === "cd") {
        const target = words[1] ?? process.env.HOME ?? localCwd;
        localCwd = resolve(localCwd, target);
        return;
      }
      if (words[0] === "gh" && words[1] === "pr" && words[2] === "merge") {
        candidates.push({ command: words.join(" "), commit: null });
        return;
      }
      if (words[0] === "git") {
        const subcommand = gitSubcommand(words.slice(1));
        if (subcommand === "push") {
          const candidate = pushCandidate(words.slice(1), localCwd, words.join(" "));
          if (candidate) candidates.push(candidate);
        } else if (subcommand === null && hasGitAndPush(words.join(" "))) ambiguous = true;
        return;
      }
      if (hasGitAndPush(words.join(" "))) ambiguous = true;
    };
    for (const part of parts) {
      if (["&&", "||", ";", "|", "|&"].includes(part)) run();
      else command.push(part);
    }
    run();
  };
  examine(parsed.tokens, cwd);
  if (ambiguous && candidates.length === 0 && hasGitAndPush(text)) candidates.push({ command: text, commit: null });
  return candidates;
}

function deny(reason) {
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason
    }
  })}\n`);
}

function coreResult(value) {
  return isRecord(value) && typeof value.caseId === "string" &&
    (value.decision === "allow" || value.decision === "deny") && typeof value.reason === "string";
}

async function askGate(candidate) {
  const response = await fetch(new URL("/gate", CORE_URL), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(candidate), signal: AbortSignal.timeout(GATE_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error("Recon core returned an error.");
  const result = await response.json();
  if (!coreResult(result)) throw new Error("Recon core returned an invalid response.");
  return result;
}

async function main() {
  let raw = "";
  let gated = false;
  try {
    raw = await readInput();
    lastRawInput = raw;
    let event;
    try { event = JSON.parse(raw); } catch { event = null; }
    if (!isRecord(event) || typeof event.tool_input?.command !== "string") {
      if (looksLikeGateText(raw)) { gated = true; deny("Recon could not parse this command safely; it is denied."); }
      else process.stderr.write("[recon] PreToolUse received malformed input.\n");
      return;
    }
    const command = event.tool_input.command;
    const cwd = typeof event.cwd === "string" ? event.cwd : process.cwd();
    const candidates = commandCandidates(command, cwd);
    gated = candidates.length > 0;
    lastCommandWasGated = gated;
    for (const candidate of candidates) {
      let result;
      try { result = await askGate(candidate); }
      catch {
        deny("Recon could not check this command; it is denied.");
        return;
      }
      if (result.decision !== "allow") { deny(result.reason); return; }
    }
  } catch (error) {
    process.stderr.write(`[recon] PreToolUse failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
    if (gated || looksLikeGateText(raw)) deny("Recon failed while checking this command; it is denied.");
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`[recon] PreToolUse crashed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  if (lastCommandWasGated || looksLikeGateText(lastRawInput)) deny("Recon failed while checking this command; it is denied.");
}
