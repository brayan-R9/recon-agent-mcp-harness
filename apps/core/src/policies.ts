import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
  PolicyFrontmatterSchema,
  ReleasePolicyFrontmatterSchema,
  type PolicyFrontmatter,
  type ReleasePolicyFrontmatter,
  type ReleaseRule
} from "@recon/shared";

const DEFAULT_POLICY_DIRECTORY = fileURLToPath(new URL("../../../data/policies/", import.meta.url));
const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export interface PolicyPage {
  id: PolicyFrontmatter["id"];
  fileName: string;
  frontmatter: PolicyFrontmatter;
  body: string;
}

export interface LoadedPolicies {
  pages: PolicyPage[];
  releases: ReleasePolicyFrontmatter;
  rules: ReleaseRule[];
}

export function loadPolicies(directory = DEFAULT_POLICY_DIRECTORY): LoadedPolicies {
  const fileNames = readdirSync(directory).filter((fileName) => fileName.endsWith(".md")).sort();
  if (!fileNames.includes("releases.md")) {
    throw new Error(`Required policy file is missing: ${join(directory, "releases.md")}`);
  }

  const pages = fileNames.map((fileName) => loadPolicyPage(join(directory, fileName)));
  const releasePage = pages.find((page) => page.fileName === "releases.md");
  if (!releasePage) throw new Error(`Required policy file is missing: ${join(directory, "releases.md")}`);

  const parsedRelease = ReleasePolicyFrontmatterSchema.safeParse(releasePage.frontmatter);
  if (!parsedRelease.success) {
    throw new Error(`Invalid releases.md frontmatter: ${parsedRelease.error.message}`);
  }

  return {
    pages,
    releases: parsedRelease.data,
    rules: parsedRelease.data.rules
  };
}

function loadPolicyPage(path: string): PolicyPage {
  const fileName = basename(path);
  const contents = readFileSync(path, "utf8");
  const match = FRONTMATTER_PATTERN.exec(contents);
  if (!match) throw new Error(`Policy file must have YAML frontmatter: ${fileName}`);

  let rawFrontmatter: unknown;
  try {
    rawFrontmatter = parseYaml(match[1] ?? "", { uniqueKeys: true }) as unknown;
  } catch (error) {
    throw new Error(`Could not parse policy frontmatter in ${fileName}: ${errorMessage(error)}`);
  }

  const result = PolicyFrontmatterSchema.safeParse(rawFrontmatter);
  if (!result.success) {
    throw new Error(`Invalid policy frontmatter in ${fileName}: ${result.error.message}`);
  }

  const expectedId = fileName.slice(0, -".md".length);
  if (result.data.id !== expectedId) {
    throw new Error(`Policy id in ${fileName} must be ${expectedId}.`);
  }

  return {
    id: result.data.id,
    fileName,
    frontmatter: result.data,
    body: match[2] ?? ""
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
