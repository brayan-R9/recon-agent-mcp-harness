import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = resolve(".");
const promptHook = resolve("hooks/user-prompt.mjs");
const gateHook = resolve("hooks/pre-tool.mjs");
let temp;
let mainRepo;
let cwd;
let xRepo;

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), "recon-hook-child-test-"));
  mainRepo = join(temp, "repo");
  await makeRepo(mainRepo);
  await execFileSyncAsync("git", ["-C", mainRepo, "branch", "fix"]);
  cwd = join(temp, "cwd");
  await mkdir(cwd);
  xRepo = join(temp, "x");
  await makeRepo(xRepo);
});

afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }); });

async function execFileSyncAsync(command, args) {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  await promisify(execFile)(command, args);
}

async function makeRepo(path) {
  await mkdir(path, { recursive: true });
  execFileSync("git", ["init", "-b", "main", path], { stdio: "ignore" });
  execFileSync("git", ["-C", path, "config", "user.name", "Hook Test"], { stdio: "ignore" });
  execFileSync("git", ["-C", path, "config", "user.email", "hook@example.invalid"], { stdio: "ignore" });
  await writeFile(join(path, "README.md"), "hook fixture\n");
  execFileSync("git", ["-C", path, "add", "README.md"]);
  execFileSync("git", ["-C", path, "commit", "-m", "fixture"], { stdio: "ignore" });
}

function runHook(script, input, coreUrl, options = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [script], {
      cwd: options.cwd ?? mainRepo,
      env: { ...process.env, RECON_CORE_URL: coreUrl },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill("SIGKILL"), options.childTimeoutMs ?? 8_000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      if (signal === "SIGKILL") return reject(new Error("Hook child exceeded the test timeout."));
      resolveResult({ code, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

async function fakeCore(handler = (_request, response) => sendJson(response, 200, { caseId: "case-1", decision: "allow", reason: "Allowed by fake policy." })) {
  const calls = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8").on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      let body;
      try { body = JSON.parse(raw); } catch { body = null; }
      calls.push({ path: request.url, body });
      handler({ request, body, raw, calls }, response);
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  return {
    calls,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolveClose) => server.close(resolveClose))
  };
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function input(command, workdir = mainRepo) {
  return JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: workdir, tool_input: { command } });
}

describe("PreToolUse command detection in the real child hook", () => {
  it("gates all requested main pushes and PR merges and passes the commit being pushed", async () => {
    const server = await fakeCore();
    try {
      const sha = execFileSync("git", ["-C", mainRepo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      const xsha = execFileSync("git", ["-C", xRepo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      const cases = [
        ["git push origin main", mainRepo, sha],
        ["git push", mainRepo, sha],
        ["git push origin fix:main", mainRepo, sha],
        ["git -C ../x push origin main", cwd, xsha],
        ["npm test && git push", mainRepo, sha],
        ['bash -lc "git push origin main"', mainRepo, sha],
        ["gh pr merge 12", mainRepo, null],
        ["git push --force origin main", mainRepo, sha],
        ["git push origin +fix:main", mainRepo, sha],
        ["git push origin HEAD:main", mainRepo, sha],
        ["git push origin HEAD", mainRepo, sha],
        ["git push origin refs/heads/main", mainRepo, sha],
        ["git push --all", mainRepo, sha],
        ["git push --mirror", mainRepo, sha],
        ["git push -u origin main", mainRepo, sha],
        ["git push origin :main", mainRepo, null],
        ["env X=1 git push origin main", mainRepo, sha],
        ['sh -c "git push origin main"', mainRepo, sha],
        ["zsh -c 'git push origin main'", mainRepo, sha],
        ["printf ok | git push origin main", mainRepo, sha],
        ["cd x && git push origin main", temp, xsha]
      ];
      for (const [command, workdir, expectedCommit] of cases) {
        const result = await runHook(gateHook, input(command, workdir), server.url);
        expect(result.code, command).toBe(0);
        expect(result.stderr, command).toBe("");
        expect(result.stdout, command).toBe("");
      }
      expect(server.calls).toHaveLength(cases.length);
      expect(server.calls.map((call) => call.body.commit)).toEqual(cases.map(([, , commit]) => commit));
      expect(server.calls.map((call) => call.body.command)).toContain("gh pr merge 12");
    } finally { await server.close(); }
  }, 20_000);

  it("leaves feature pushes, fetch, status, log, and commit messages alone", async () => {
    const server = await fakeCore();
    try {
      const commands = [
        "git push origin feature",
        "git push origin feature:feature",
        "git fetch",
        'git commit -m "push to main"',
        "git status",
        "git log"
      ];
      for (const command of commands) {
        const result = await runHook(gateHook, input(command), server.url);
        expect(result.code, command).toBe(0);
        expect(result.stdout).toBe("");
      }
      expect(server.calls).toHaveLength(0);
    } finally { await server.close(); }
  }, 12_000);

  it("denies when the core refuses, hangs past 3 seconds, returns 500, or returns invalid JSON", async () => {
    const closed = await fakeCore();
    const refusedUrl = closed.url;
    await closed.close();
    const refused = await runHook(gateHook, input("git push origin main"), refusedUrl);
    expectDeny(refused);

    const hanging = await fakeCore((_request, _response) => { /* Keep the request open past the hook timeout. */ });
    const start = performance.now();
    try {
      const result = await runHook(gateHook, input("git push origin main"), hanging.url, { childTimeoutMs: 7_000 });
      expectDeny(result);
      expect(performance.now() - start).toBeGreaterThanOrEqual(2_700);
      expect(performance.now() - start).toBeLessThan(6_500);
    } finally { await hanging.close(); }

    const errorServer = await fakeCore((_request, response) => sendJson(response, 500, { error: "unavailable" }));
    try { expectDeny(await runHook(gateHook, input("git push origin main"), errorServer.url)); }
    finally { await errorServer.close(); }

    const invalidServer = await fakeCore((_request, response) => { response.writeHead(200); response.end("not-json"); });
    try { expectDeny(await runHook(gateHook, input("git push origin main"), invalidServer.url)); }
    finally { await invalidServer.close(); }
  }, 15_000);

  it("denies malformed stdin that contains a push command", async () => {
    const server = await fakeCore();
    try {
      const result = await runHook(gateHook, "git push origin main", server.url);
      expectDeny(result);
      expect(server.calls).toHaveLength(0);
    } finally { await server.close(); }
  }, 10_000);

  it("gates a genuinely ambiguous shell command containing git and push", async () => {
    const server = await fakeCore((_request, response) => sendJson(response, 200, {
      caseId: "case-deny", decision: "deny", reason: "Fake policy denied this command."
    }));
    try {
      const result = await runHook(gateHook, input("echo git push ???"), server.url);
      expectDeny(result);
      expect(server.calls).toHaveLength(1);
      expect(server.calls[0].body.commit).toBeNull();
    } finally { await server.close(); }
  }, 10_000);
});

function expectDeny(result) {
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  const lines = result.stdout.trim().split("\n");
  expect(lines).toHaveLength(1);
  const output = JSON.parse(lines[0]);
  expect(output.hookSpecificOutput).toMatchObject({
    hookEventName: "PreToolUse",
    permissionDecision: "deny"
  });
  expect(typeof output.hookSpecificOutput.permissionDecisionReason).toBe("string");
}

describe("UserPromptSubmit real child hook output", () => {
  it("prints one hookSpecificOutput object for coaching and no stdout for allow", async () => {
    const server = await fakeCore((_request, response) => sendJson(response, 200, {
      caseId: "case-coach", verdict: "coach", rule: { id: "release-friday" }, source: "user-prompt", question: "Can Maya wait until Monday?"
    }));
    try {
      const result = await runHook(promptHook, JSON.stringify({ prompt: "How to release?", cwd: mainRepo, session_id: "session-7" }), server.url);
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      const lines = result.stdout.trim().split("\n");
      expect(lines).toHaveLength(1);
      const value = JSON.parse(lines[0]);
      expect(value.hookSpecificOutput).toMatchObject({ hookEventName: "UserPromptSubmit" });
      expect(value.hookSpecificOutput.additionalContext).toContain("case-coach");
      expect(value.hookSpecificOutput.additionalContext).toContain("Can Maya wait until Monday?");
      expect(server.calls[0].body.sessionId).toBe("session-7");
    } finally { await server.close(); }

    const allowServer = await fakeCore((_request, response) => sendJson(response, 200, {
      caseId: "case-allow", verdict: "allow", rule: null, source: "user-prompt", question: ""
    }));
    try {
      const result = await runHook(promptHook, JSON.stringify({ prompt: "Hello", cwd: mainRepo }), allowServer.url);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe("");
    } finally { await allowServer.close(); }
  }, 10_000);

  it("prints only unavailable context on a core error", async () => {
    const server = await fakeCore((_request, response) => sendJson(response, 500, { error: "hidden" }));
    try {
      const result = await runHook(promptHook, JSON.stringify({ prompt: "release this", cwd: mainRepo }), server.url);
      expect(result.code).toBe(0);
      expect(result.stderr).not.toBe("");
      const lines = result.stdout.trim().split("\n");
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]).hookSpecificOutput.additionalContext).toContain("no release approval can be assumed");
      expect(result.stdout).not.toContain("hidden");
    } finally { await server.close(); }
  }, 10_000);
});
