import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import packageManifest from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const stub = fileURLToPath(new URL("./command-stub.mjs", import.meta.url));
const messages = {
  "dev:web": "dev:web is not implemented yet; Milestone 6 adds the web UI.",
  eval: "eval is not implemented yet; Milestone 4 adds the live evaluation. No model was called."
};

describe("placeholder commands", () => {
  for (const command of ["dev:web", "eval"]) {
    it(`${command} reports the placeholder and exits nonzero`, () => {
      expect(packageManifest.scripts[command]).toBe(`node scripts/command-stub.mjs ${command}`);

      const result = spawnSync(process.execPath, [stub, command], {
        cwd: root,
        encoding: "utf8"
      });

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr.trim()).toBe(`[recon] ${messages[command]}`);
      expect(result.stdout).toBe("");
    });
  }

  it("starts the core service from the dev:core command", () => {
    expect(packageManifest.scripts["dev:core"]).toBe("node --import tsx apps/core/src/server.ts");
  });

  it("sets the mock model flag for tests", () => {
    expect(process.env.RECON_MOCK_LLM).toBe("1");
  });
});
