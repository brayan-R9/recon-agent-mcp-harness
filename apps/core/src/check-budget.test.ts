import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createCoreApp } from "./app.js";
import { CHECK_RESPONSE_BUDGET_MS, CHECK_TOTAL_BUDGET_MS } from "./api-constants.js";
import type { ModelClient } from "./llm.js";

const samples: number[] = [];
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

afterAll(() => {
  const longest = Math.max(0, ...samples);
  process.stderr.write(`Longest /check time seen in tests: ${longest.toFixed(1)} ms\n`);
});

describe("/check total model-call budget", () => {
  it("keeps the complete model budget below the prompt-hook timeout and returns on expiry", async () => {
    expect(CHECK_TOTAL_BUDGET_MS).toBeLessThan(25_000);
    expect(CHECK_RESPONSE_BUDGET_MS).toBeLessThan(25_000);
    const home = await mkdtemp(join(tmpdir(), "recon-check-budget-"));
    homes.push(home);
    let calls = 0;
    const client = {
      responses: {
        parse: (_request: unknown, options?: { signal?: AbortSignal }) => new Promise<never>((_resolve, reject) => {
          calls += 1;
          const signal = options?.signal;
          if (signal?.aborted) reject(new Error("aborted"));
          else signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        })
      }
    } as unknown as ModelClient;
    const app = await createCoreApp({
      environment: {
        RECON_HOME: home,
        RECON_MOCK_LLM: "0",
        OPENAI_API_KEY: "test-key-only",
        RECON_TZ: "Asia/Kolkata",
        RECON_NOW: "2026-12-11T16:00:00+05:30"
      },
      modelClient: client,
      checkBudgetMs: 60
    });
    const startedAt = performance.now();
    const response = await app.request("/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "How do I release on Friday?", source: "budget-test" })
    });
    const elapsed = performance.now() - startedAt;
    samples.push(elapsed);
    expect(response.status).toBe(200);
    expect(elapsed).toBeLessThan(1_000);
    expect(calls).toBe(1);
    expect(await response.json()).toMatchObject({ verdict: "coach", degraded: true });
  });

  it("returns a fail-closed timeout response when /check exceeds its response budget", async () => {
    const home = await mkdtemp(join(tmpdir(), "recon-check-response-budget-"));
    homes.push(home);
    const client = {
      responses: { parse: () => new Promise<never>(() => undefined) }
    } as unknown as ModelClient;
    const app = await createCoreApp({
      environment: {
        RECON_HOME: home,
        RECON_MOCK_LLM: "0",
        OPENAI_API_KEY: "test-key-only",
        RECON_TZ: "Asia/Kolkata",
        RECON_NOW: "2026-12-11T16:00:00+05:30"
      },
      modelClient: client,
      checkBudgetMs: 500,
      checkResponseBudgetMs: 40
    });
    const startedAt = performance.now();
    const response = await app.request("/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "How do I release on Friday?", source: "budget-test" })
    });
    const elapsed = performance.now() - startedAt;
    samples.push(elapsed);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "Recon could not finish /check within its time budget." });
    expect(elapsed).toBeLessThan(500);
  });
});
