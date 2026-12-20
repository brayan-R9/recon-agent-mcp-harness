import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const temporaryHomes = [];

afterEach(async () => {
  await Promise.all(temporaryHomes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Could not read test port.");
  const port = address.port;
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => error ? rejectClose(error) : resolveClose());
  });
  return port;
}

function waitForReady(child, expected) {
  return new Promise((resolveReady, rejectReady) => {
    let output = "";
    const timeout = setTimeout(() => rejectReady(new Error(`Core did not start. Output: ${output}`)), 5_000);
    const finish = (callback, value) => {
      clearTimeout(timeout);
      callback(value);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes(expected)) finish(resolveReady, output);
    });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", (error) => finish(rejectReady, error));
    child.once("exit", (code, signal) => finish(rejectReady, new Error(`Core exited (${code ?? signal}). Output: ${output}`)));
  });
}

async function stopProcess(child) {
  if (child.exitCode !== null) return;
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else if (child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  await new Promise((resolveExit) => {
    if (child.exitCode !== null) return resolveExit();
    const timeout = setTimeout(() => {
      if (process.platform === "win32") child.kill("SIGKILL");
      else if (child.pid !== undefined) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }
      resolveExit();
    }, 2_000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolveExit();
    });
  });
}

describe("mock core startup", () => {
  it("starts npm run dev:core without an env file or API key", async () => {
    const home = await mkdtemp(join(tmpdir(), "recon-dev-core-test-"));
    temporaryHomes.push(home);
    const reconHome = join(home, ".recon");
    const port = await freePort();
    const environment = {
      ...process.env,
      HOME: home,
      RECON_HOME: reconHome,
      RECON_MOCK_LLM: "1",
      RECON_PORT: String(port)
    };
    delete environment.OPENAI_API_KEY;

    const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev:core"], {
      cwd: resolve("."),
      env: environment,
      detached: process.platform !== "win32",
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    try {
      const output = await waitForReady(child, `Core listening on http://127.0.0.1:${port}`);
      expect(output).toContain(`Core listening on http://127.0.0.1:${port}`);
    } finally {
      await stopProcess(child);
    }
  }, 10_000);
});
