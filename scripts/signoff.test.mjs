import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const homes = [];

async function temporaryHome() {
  const home = await mkdtemp(join(tmpdir(), "recon-signoff-cli-test-"));
  homes.push(home);
  return home;
}

function runSignoff(home, args, environment = {}) {
  return spawnSync("npm", ["run", "signoff", "--", ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      RECON_HOME: home,
      RECON_NOW: "2026-12-11T16:00:00+05:30",
      RECON_TZ: "Asia/Kolkata",
      ...environment
    }
  });
}

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

describe("human sign-off command", () => {
  it("creates RECON_HOME and writes an offset-bearing full-SHA record", async () => {
    const home = join(await temporaryHome(), "nested", "recon");
    const sha = "a".repeat(40);
    const result = runSignoff(home, ["--commit", sha, "--by", "priya", "--hours", "2"]);

    expect(result.status).toBe(0);
    const records = JSON.parse(await readFile(join(home, "signoffs.json"), "utf8"));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ commit: sha, approvedBy: "priya", expiresAt: "2026-12-11T12:30:00.000Z" });
    expect((await readdir(home)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps all existing records when adding a sign-off", async () => {
    const home = await temporaryHome();
    const existing = [{ commit: "b".repeat(40), approvedBy: "lee", expiresAt: "2026-12-13T16:00:00+05:30" }];
    await writeFile(join(home, "signoffs.json"), JSON.stringify(existing));
    const result = runSignoff(home, ["--commit", "a".repeat(40), "--by", "priya", "--hours", "1"]);

    expect(result.status).toBe(0);
    const records = JSON.parse(await readFile(join(home, "signoffs.json"), "utf8"));
    expect(records).toHaveLength(2);
    expect(records[0]).toEqual(existing[0]);
    expect(records[1]).toMatchObject({
      commit: "a".repeat(40),
      approvedBy: "priya",
      expiresAt: "2026-12-11T11:30:00.000Z"
    });
  });

  it("rejects a non-full SHA without writing a record", async () => {
    const home = await temporaryHome();
    const result = runSignoff(home, ["--commit", "abc123", "--by", "priya", "--hours", "1"]);
    expect(result.status).not.toBe(0);
    await expect(readFile(join(home, "signoffs.json"), "utf8")).rejects.toThrow();
  });

  it("refuses to overwrite a malformed existing file", async () => {
    const home = await temporaryHome();
    const malformed = "{broken";
    await writeFile(join(home, "signoffs.json"), malformed);
    const result = runSignoff(home, ["--commit", "a".repeat(40), "--by", "priya", "--hours", "1"]);

    expect(result.status).not.toBe(0);
    expect(await readFile(join(home, "signoffs.json"), "utf8")).toBe(malformed);
  });

  it("rejects zero, negative, and non-finite hours", async () => {
    const home = await temporaryHome();
    for (const hours of ["0", "-1", "Infinity"]) {
      expect(runSignoff(home, ["--commit", "a".repeat(40), "--by", "priya", "--hours", hours]).status).not.toBe(0);
    }
  });

  it("refuses to create a record when the configured clock is invalid", async () => {
    const home = await temporaryHome();
    const result = runSignoff(
      home,
      ["--commit", "a".repeat(40), "--by", "priya", "--hours", "1"],
      { RECON_NOW: "2026-12-11T16:00:00" }
    );

    expect(result.status).not.toBe(0);
    await expect(readFile(join(home, "signoffs.json"), "utf8")).rejects.toThrow();
  });
});
