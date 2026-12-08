import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const vitestCli = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));
const result = spawnSync(process.execPath, [vitestCli, "run"], {
  env: { ...process.env, RECON_MOCK_LLM: "1" },
  stdio: "inherit"
});

if (result.error) {
  console.error(`[recon] Could not start Vitest: ${result.error.message}`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
