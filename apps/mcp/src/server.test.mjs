import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

const children = [];
const servers = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

function startFakeCore(status = 200) {
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const requestBody = JSON.parse(body);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(status === 200 ? {
        caseId: "case-mcp",
        verdict: "coach",
        rule: null,
        source: requestBody.source,
        message: "Friday releases need an on-call sign-off.",
        question: "Can this wait?",
        degraded: false
      } : { error: "temporary core failure" }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    servers.push(server);
    resolve(`http://127.0.0.1:${server.address().port}`);
  }));
}

function startMcp(coreUrl) {
  const child = spawn(process.execPath, ["--import", "tsx", "apps/mcp/src/server.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, RECON_CORE_URL: coreUrl },
    stdio: ["pipe", "pipe", "pipe"]
  });
  children.push(child);
  const lines = [];
  const waiters = [];
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => {
    try {
      const message = JSON.parse(line);
      lines.push(message);
      for (const waiter of [...waiters]) {
        const match = lines.find((item) => item.id === waiter.id);
        if (match) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(match); }
      }
    } catch { /* A protocol stdout line must be JSON; preserve it as a failing record. */
      lines.push({ invalidLine: line });
    }
  });
  return {
    child,
    lines,
    send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    waitForId: (id) => {
      const found = lines.find((item) => item.id === id);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for MCP response ${id}`)), 5_000);
        waiters.push({ id, resolve: (message) => { clearTimeout(timer); resolve(message); } });
      });
    }
  };
}

describe("MCP server stdio integration", () => {
  it("registers tools and proxies recon_check without writing logs to stdout", async () => {
    const coreUrl = await startFakeCore();
    const mcp = startMcp(coreUrl);
    mcp.send({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "recon-test", version: "1" } }
    });
    const initialized = await mcp.waitForId(1);
    expect(initialized.result.serverInfo.name).toBe("recon");
    expect(initialized.result.instructions).toContain("recon_check");
    mcp.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    mcp.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const tools = await mcp.waitForId(2);
    expect(tools.result.tools.map((tool) => tool.name)).toEqual(["recon_check", "recon_reply"]);
    mcp.send({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "recon_check", arguments: { message: "How do I release?" } }
    });
    const called = await mcp.waitForId(3);
    expect(called.result.isError).not.toBe(true);
    expect(called.result.content[0].text).toContain("case-mcp");
    expect(mcp.lines.every((line) => typeof line.id === "number" || line.invalidLine === undefined)).toBe(true);
  }, 10_000);

  it("returns an MCP tool error and says no approval can be assumed when the core fails", async () => {
    const coreUrl = await startFakeCore(500);
    const mcp = startMcp(coreUrl);
    mcp.send({
      jsonrpc: "2.0", id: 11, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "recon-test", version: "1" } }
    });
    await mcp.waitForId(11);
    mcp.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    mcp.send({
      jsonrpc: "2.0", id: 12, method: "tools/call",
      params: { name: "recon_check", arguments: { message: "Deploy to production" } }
    });
    const result = await mcp.waitForId(12);
    expect(result.result.isError).toBe(true);
    expect(result.result.content[0].text).toMatch(/no approval can be assumed/i);
  }, 10_000);
});
