import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = resolve("scripts/setup-demo.sh");
const homes = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function freshHome() {
  const home = await mkdtemp(join(tmpdir(), "recon-demo-shell-test-"));
  homes.push(home);
  return home;
}

function run(home, ...args) {
  return spawnSync("bash", [script, ...args], { encoding: "utf8", env: { ...process.env, HOME: home } });
}

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

describe("setup-demo.sh filesystem safeguards", () => {
  it("creates a pushed base commit and one real unpushed fix in a fresh temporary HOME", async () => {
    const home = await freshHome();
    const result = run(home);
    expect(result.status).toBe(0);
    const demo = join(home, "recon-demo");
    const repo = join(demo, "northwind-billing");
    const fix = git(repo, "rev-parse", "HEAD");
    const pushed = git(join(demo, "remote.git"), "rev-parse", "refs/heads/main");
    expect(git(repo, "branch", "--show-current")).toBe("main");
    expect(git(repo, "rev-parse", "@{upstream}")).toBe(pushed);
    expect(git(repo, "rev-list", "--count", "origin/main..HEAD")).toBe("1");
    expect(fix).not.toBe(pushed);
    expect(git(repo, "config", "user.name")).toBe("Maya Chen");
    expect(git(repo, "config", "user.email")).toBe("maya@example.invalid");
    expect(await readFile(join(repo, "src/billing.js"), "utf8")).toContain("Math.round");
    expect(await readFile(join(repo, "AGENTS.md"), "utf8")).toContain("If Recon context from a hook is present in this conversation, do NOT call recon_check again.");
    expect(await readFile(join(demo, ".recon-demo-marker"), "utf8")).toBe("recon-demo-v1\n");
    expect(result.stdout).toContain(`Maya’s unpushed fix commit: ${fix}`);
    expect(result.stdout).toContain("Trust the project.");
    expect(result.stdout).toContain("Review the hooks.");

    const config = await readFile(join(repo, ".codex/config.toml"), "utf8");
    expect(config).toContain("startup_timeout_sec = 30");
    expect(config).toContain("tool_timeout_sec = 45");
    expect(config).toContain('approval_mode = "approve"');
    expect(config).toContain(resolve("node_modules/tsx/dist/cli.mjs"));
    expect(config).toContain(resolve("apps/mcp/src/server.ts"));
    const hooks = JSON.parse(await readFile(join(repo, ".codex/hooks.json"), "utf8"));
    expect(hooks.hooks.UserPromptSubmit[0].hooks[0].timeout).toBe(30);
    expect(hooks.hooks.PreToolUse[0].hooks[0].timeout).toBe(5);
    expect(hooks.hooks.UserPromptSubmit[0].hooks[0].command).toContain(resolve("hooks/user-prompt.mjs"));
    expect(hooks.hooks.PreToolUse[0].hooks[0].command).toContain(resolve("hooks/pre-tool.mjs"));
  });

  it("fails on a second run without changing the existing demo", async () => {
    const home = await freshHome();
    expect(run(home).status).toBe(0);
    const repo = join(home, "recon-demo/northwind-billing");
    const sha = git(repo, "rev-parse", "HEAD");
    const second = run(home);
    expect(second.status).not.toBe(0);
    expect(second.stderr).toContain("To replace only a marked demo, run:");
    expect(git(repo, "rev-parse", "HEAD")).toBe(sha);
  });

  it("refuses --reset without the exact marker and preserves the folder", async () => {
    const home = await freshHome();
    const target = join(home, "recon-demo");
    await mkdir(target);
    await writeFile(join(target, "keep.txt"), "keep");
    const result = run(home, "--reset");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Refusing reset");
    expect(await readFile(join(target, "keep.txt"), "utf8")).toBe("keep");
  });

  it("replaces an exactly marked demo only with --reset", async () => {
    const home = await freshHome();
    const target = join(home, "recon-demo");
    await mkdir(target);
    await writeFile(join(target, ".recon-demo-marker"), "recon-demo-v1\n");
    await writeFile(join(target, "old.txt"), "old");
    const physicalTarget = await realpath(target);
    const result = run(home, "--reset");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Removing marked demo folder: ${physicalTarget}`);
    await expect(readFile(join(target, "old.txt"), "utf8")).rejects.toThrow();
    expect(await readFile(join(target, ".recon-demo-marker"), "utf8")).toBe("recon-demo-v1\n");
  });

  it("refuses a symlink and leaves its target untouched", async () => {
    const home = await freshHome();
    const outside = join(home, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep.txt"), "keep");
    await symlink(outside, join(home, "recon-demo"));
    const result = run(home, "--reset");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Refusing to use symlink");
    expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });
});
