import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPolicies } from "./policies.js";

const directories: string[] = [];

async function policyDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "recon-policy-test-"));
  directories.push(directory);
  return directory;
}

async function writeRelease(directory: string, rules: unknown = [{
  id: "friday-signoff",
  title: "Friday production releases need on-call sign-off",
  action: "release",
  environment: "production",
  days: ["friday"],
  requires: "oncall_signoff"
}]): Promise<void> {
  await writeFile(join(directory, "releases.md"), `---\nid: releases\ntitle: How we release\nrules: ${JSON.stringify(rules)}\ncoaching:\n  must_cover: [rollback, weekend_watch, can_wait, signoff]\n---\nRelease policy body.\n`);
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("policy loader", () => {
  it("loads and validates release rules and preserves the Markdown body", async () => {
    const directory = await policyDirectory();
    await writeRelease(directory);

    const loaded = loadPolicies(directory);
    expect(loaded.releases.rules[0]?.title).toBe("Friday production releases need on-call sign-off");
    expect(loaded.releases.rules[0]?.days).toEqual(["friday"]);
    expect(loaded.releases.rules[0]?.environment).toBe("production");
    expect(loaded.pages.find((page) => page.id === "releases")?.body).toContain("Release policy body.");
  });

  it("loads policy-controlled environment, days, and optional sign-off requirement", async () => {
    const directory = await policyDirectory();
    await writeRelease(directory, [{
      id: "thursday-release",
      title: "Thursday staging releases do not need sign-off",
      action: "release",
      environment: "non_production",
      days: ["thursday"],
      requires: null
    }]);

    const loaded = loadPolicies(directory);
    expect(loaded.releases.rules[0]).toMatchObject({
      environment: "non_production",
      days: ["thursday"],
      requires: null
    });
  });

  it("throws when releases.md is missing", async () => {
    const directory = await policyDirectory();
    await mkdir(directory, { recursive: true });
    await expect(Promise.resolve().then(() => loadPolicies(directory))).rejects.toThrow(/releases\.md/i);
  });

  it("throws when releases.md has broken YAML or invalid frontmatter", async () => {
    const directory = await policyDirectory();
    await writeFile(join(directory, "releases.md"), "---\nid: releases\nrules: [\n---\n");
    await expect(Promise.resolve().then(() => loadPolicies(directory))).rejects.toThrow();
  });

  it("rejects a release rule with an empty days list", async () => {
    const directory = await policyDirectory();
    await writeRelease(directory, [{
      id: "friday-signoff",
      title: "Friday production releases need on-call sign-off",
      action: "release",
      environment: "production",
      days: [],
      requires: "oncall_signoff"
    }]);

    expect(() => loadPolicies(directory)).toThrow();
  });

  it("rejects a release rule with a missing or blank title", async () => {
    for (const rule of [
      {
        id: "friday-signoff",
        action: "release",
        environment: "production",
        days: ["friday"],
        requires: "oncall_signoff"
      },
      {
        id: "friday-signoff",
        title: "   ",
        action: "release",
        environment: "production",
        days: ["friday"],
        requires: "oncall_signoff"
      }
    ]) {
      const directory = await policyDirectory();
      await writeRelease(directory, [rule]);
      expect(() => loadPolicies(directory)).toThrow(/title/i);
    }
  });

  it("rejects duplicate and unknown day names in a release rule", async () => {
    for (const days of [["friday", "friday"], ["funday"]]) {
      const directory = await policyDirectory();
      await writeRelease(directory, [{
        id: "friday-signoff",
        title: "Friday production releases need on-call sign-off",
        action: "release",
        environment: "production",
        days,
        requires: "oncall_signoff"
      }]);
      expect(() => loadPolicies(directory)).toThrow();
    }
  });

  it("throws when releases.md contains no release rules", async () => {
    const directory = await policyDirectory();
    await writeRelease(directory, []);
    expect(() => loadPolicies(directory)).toThrow(/rule/i);
  });
});
