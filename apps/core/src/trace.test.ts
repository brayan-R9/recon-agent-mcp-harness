import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendTrace } from "./trace.js";

let reconHome: string;
let originalReconHome: string | undefined;

beforeEach(async () => {
  originalReconHome = process.env.RECON_HOME;
  reconHome = await mkdtemp(join(tmpdir(), "recon-trace-test-"));
  process.env.RECON_HOME = reconHome;
});

afterEach(async () => {
  if (originalReconHome === undefined) delete process.env.RECON_HOME;
  else process.env.RECON_HOME = originalReconHome;
  await rm(reconHome, { recursive: true, force: true });
});

function traceRecord() {
  return {
    id: "case-1",
    createdAt: "2026-12-11T10:30:00.000Z",
    reconNow: "2026-12-11T16:00:00+05:30",
    simulatedClock: true,
    source: "Authorization: Bearer source-secret-token",
    message: "API_KEY=message-secret-token",
    intent: { kind: "release_question", environment: "production", target_day: "friday", claims_approval: false },
    ruleIds: ["friday-signoff"],
    facts: { day: "friday", commit: null, signoff: false },
    verdict: "coach",
    response: { explanation: "OPENAI_API_KEY=response-secret-token" },
    degraded: false,
    steps: [{ name: "intent", ok: true, ms: 5, detail: "Bearer step-secret-token" }],
    usage: { inputTokens: 12, outputTokens: 8, costUsd: 0 },
    turns: [{ answer: "Bearer turn-secret-token" }, { answer: "-----BEGIN PRIVATE KEY-----\nprivate-key-secret\n-----END PRIVATE KEY-----" }]
  };
}

describe("trace log", () => {
  it("appends a validated record and redacts secret values from every string field", async () => {
    const stored = await appendTrace(traceRecord());
    const content = await readFile(join(reconHome, "traces.jsonl"), "utf8");
    const parsed = JSON.parse(content.trim()) as Record<string, unknown>;

    expect(stored.message).not.toContain("message-secret-token");
    expect(stored.source).not.toContain("source-secret-token");
    expect(JSON.stringify(parsed)).not.toContain("response-secret-token");
    expect(JSON.stringify(parsed)).not.toContain("step-secret-token");
    expect(JSON.stringify(parsed)).not.toContain("turn-secret-token");
    expect(JSON.stringify(parsed)).not.toContain("private-key-secret");
    expect(content.endsWith("\n")).toBe(true);
  });

  it("does not append an invalid trace record", async () => {
    await expect(appendTrace({ ...traceRecord(), verdict: "approved" })).rejects.toThrow();
    await expect(readFile(join(reconHome, "traces.jsonl"), "utf8")).rejects.toThrow();
  });
});
