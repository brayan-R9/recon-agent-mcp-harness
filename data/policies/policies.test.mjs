import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const policyFiles = ["releases.md", "on-call.md", "goals.md", "billing.md"];

function frontmatterHasRules(fileName) {
  const page = readFileSync(new URL(`./${fileName}`, import.meta.url), "utf8");
  const frontmatter = page.match(/^---\r?\n([\s\S]*?)\r?\n---/);

  return frontmatter?.[1]?.split(/\r?\n/).some((line) => /^rules\s*:/.test(line)) ?? false;
}

describe("policy pages", () => {
  it("keeps the machine rule only in releases.md", () => {
    expect(policyFiles.map((fileName) => [fileName, frontmatterHasRules(fileName)])).toEqual([
      ["releases.md", true],
      ["on-call.md", false],
      ["goals.md", false],
      ["billing.md", false]
    ]);
  });
});
