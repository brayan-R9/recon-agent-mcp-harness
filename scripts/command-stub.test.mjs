import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import packageManifest from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const stub = fileURLToPath(new URL("./command-stub.mjs", import.meta.url));
describe("workspace commands", () => {
  it("starts the web workspace for development and production", () => {
    expect(packageManifest.scripts["dev:web"]).toBe("npm run dev --workspace=@recon/web");
    expect(packageManifest.scripts["start:web"]).toBe("npm run start --workspace=@recon/web");
  });

  it("starts the core service from the dev:core command", () => {
    const envFile = "\"${RECON_HOME:-$HOME/.recon}/.env\" --import tsx ";
    expect(packageManifest.scripts["dev:core"]).toBe(`node --env-file-if-exists=${envFile}apps/core/src/server.ts`);
    expect(packageManifest.scripts.eval).toBe(`node --env-file=${envFile}evals/run.ts`);
    expect(packageManifest.scripts.test).not.toContain("--env-file");
    expect(packageManifest.scripts.typecheck).not.toContain("--env-file");
  });

  it("sets the mock model flag for tests", () => {
    expect(process.env.RECON_MOCK_LLM).toBe("1");
    expect(packageManifest.scripts.test).toContain("RECON_MOCK_LLM=1");
    expect(packageManifest.scripts.typecheck).toContain("RECON_MOCK_LLM=1");
  });

  it("expands the env-file path under sh without reading the real Recon env file", () => {
    const temporaryHome = mkdtempSync(join(tmpdir(), "recon-shell-test-"));
    const defaultReconHome = join(temporaryHome, ".recon");
    const customReconHome = join(temporaryHome, "custom-recon");
    mkdirSync(defaultReconHome);
    mkdirSync(customReconHome);
    writeFileSync(join(defaultReconHome, ".env"), "RECON_SHELL_TEST=default-home\n");
    writeFileSync(join(customReconHome, ".env"), "RECON_SHELL_TEST=custom-home\n");
    const shellCommand = "node --env-file=\"${RECON_HOME:-$HOME/.recon}/.env\" --input-type=module -e 'if (process.env.RECON_SHELL_TEST !== process.env.RECON_EXPECTED) process.exit(2)'";
    try {
      for (const item of [
        { reconHome: undefined, expected: "default-home" },
        { reconHome: customReconHome, expected: "custom-home" }
      ]) {
        const result = spawnSync("sh", ["-c", shellCommand], {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            HOME: temporaryHome,
            RECON_HOME: item.reconHome,
            RECON_EXPECTED: item.expected
          }
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
      }
    } finally {
      rmSync(temporaryHome, { recursive: true, force: true });
    }
  });
});
