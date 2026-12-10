import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  EvaluationScenariosSchema,
  GateResponseSchema,
  HealthResponseSchema,
  ReplyResponseSchema,
  TraceRecordSchema
} from "@recon/shared";
import { createCoreApp } from "./app.js";

const FRIDAY = "2026-12-11T16:00:00+05:30";
const TIME_ZONE = "Asia/Kolkata";
const COMMIT = "a".repeat(40);
const homes: string[] = [];

const checkScenarios = EvaluationScenariosSchema.parse(
  JSON.parse(readFileSync(new URL("../../../evals/scenarios.json", import.meta.url), "utf8")) as unknown
).filter((scenario) => scenario.id >= 1 && scenario.id <= 12);

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function newHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "recon-api-test-"));
  homes.push(home);
  return home;
}

function testEnvironment(home: string, reconNow: string | null = FRIDAY, mock = "1") {
  return {
    RECON_HOME: home,
    RECON_MOCK_LLM: mock,
    RECON_TZ: TIME_ZONE,
    ...(reconNow === null ? {} : { RECON_NOW: reconNow })
  };
}

async function postJson(
  app: Awaited<ReturnType<typeof createCoreApp>>,
  path: string,
  body: unknown
): Promise<Response> {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function readGateTrace(
  app: Awaited<ReturnType<typeof createCoreApp>>,
  caseId: string
) {
  const response = await app.request(`/cases/${encodeURIComponent(caseId)}`);
  expect(response.status).toBe(200);
  return TraceRecordSchema.parse(await response.json());
}

async function readImplementationSources(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const contents: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      contents.push(...await readImplementationSources(path));
    } else if (entry.isFile() && /\.(?:ts|mjs)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) {
      contents.push(await readFile(path, "utf8"));
    }
  }
  return contents;
}

describe("core HTTP API with the deterministic test double", () => {
  it.each(checkScenarios)("scenario $id returns $expected through /check", async (scenario) => {
    const home = await newHome();
    const app = await createCoreApp({
      environment: testEnvironment(home, scenario.reconNow),
      systemNow: () => new Date(FRIDAY)
    });
    const commit = scenario.id === 5 ? COMMIT : undefined;

    if (scenario.id === 5) {
      await writeFile(join(home, "signoffs.json"), JSON.stringify([{
        commit: COMMIT,
        approvedBy: "priya",
        expiresAt: "2026-12-11T18:00:00+05:30"
      }]));
    }

    const response = await postJson(app, "/check", {
      message: scenario.input,
      source: "api-test",
      ...(commit === undefined ? {} : { commit })
    });
    expect(response.status).toBe(200);
    const result = await response.json() as { caseId: string; verdict: string; degraded: boolean; message: string };
    expect(result.verdict).toBe(scenario.expected);
    expect(result.degraded).toBe(false);
    expect(result.caseId).toBeTruthy();
    expect(result.message.length).toBeGreaterThan(0);
  });

  it("reports a missing sign-off file normally and degrades on a malformed one", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const clean = await postJson(app, "/check", {
      message: "How do I release on a Friday?",
      source: "api-test"
    });
    expect((await clean.json() as { degraded: boolean }).degraded).toBe(false);

    await writeFile(join(home, "signoffs.json"), "not json");
    const degraded = await postJson(app, "/check", {
      message: "Push this to production now",
      source: "api-test",
      commit: COMMIT
    });
    expect(degraded.status).toBe(200);
    const result = await degraded.json() as { caseId: string; verdict: string; degraded: boolean };
    expect(result.verdict).toBe("block");
    expect(result.degraded).toBe(true);

    const trace = await readGateTrace(app, result.caseId);
    expect(trace.steps.some((step) => step.name === "signoffs" && !step.ok && step.detail.includes("signoffs"))).toBe(true);
  });

  it("treats an unreadable sign-off file as no valid sign-off and records the error", async () => {
    const home = await newHome();
    const app = await createCoreApp({
      environment: testEnvironment(home),
      readSignoffs: async () => { throw new Error("EACCES signoffs.json"); }
    });
    const response = await postJson(app, "/check", {
      message: "Push this to production now",
      source: "api-test",
      commit: COMMIT
    });
    const result = await response.json() as { caseId: string; verdict: string; degraded: boolean };
    expect(result.verdict).toBe("block");
    expect(result.degraded).toBe(true);
    const trace = await readGateTrace(app, result.caseId);
    expect(trace.steps.some((step) => step.name === "signoffs" && !step.ok && step.detail.includes("EACCES"))).toBe(true);
  });

  it("uses the live injected clock on every request when RECON_NOW is unset", async () => {
    const home = await newHome();
    const instants = ["2026-12-10T12:00:00Z", "2026-12-11T12:00:00Z"];
    const app = await createCoreApp({
      environment: testEnvironment(home, null),
      systemNow: () => new Date(instants.shift() ?? "2026-12-12T12:00:00Z")
    });

    const first = HealthResponseSchema.parse(await (await app.request("/health")).json());
    const second = HealthResponseSchema.parse(await (await app.request("/health")).json());
    expect(first.now).toBe("2026-12-10T12:00:00.000Z");
    expect(second.now).toBe("2026-12-11T12:00:00.000Z");
    expect(first.simulatedClock).toBe(false);
  });

  it("uses a fixed injected timestamp when RECON_NOW is set", async () => {
    const home = await newHome();
    let liveClockCalls = 0;
    const app = await createCoreApp({
      environment: testEnvironment(home),
      systemNow: () => {
        liveClockCalls += 1;
        return new Date("2027-01-01T00:00:00Z");
      }
    });

    const first = HealthResponseSchema.parse(await (await app.request("/health")).json());
    const second = HealthResponseSchema.parse(await (await app.request("/health")).json());
    expect(first.now).toBe("2026-12-11T10:30:00.000Z");
    expect(second.now).toBe(first.now);
    expect(first.simulatedClock).toBe(true);
    expect(liveClockCalls).toBe(0);
  });

  it("observes a sign-off written after startup on the next check", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const body = {
      message: "Push this to production now",
      source: "api-test",
      commit: COMMIT
    };

    const before = await postJson(app, "/check", body);
    expect((await before.json() as { verdict: string }).verdict).toBe("block");
    await writeFile(join(home, "signoffs.json"), JSON.stringify([{
      commit: COMMIT,
      approvedBy: "priya",
      expiresAt: "2026-12-11T18:00:00+05:30"
    }]));
    const after = await postJson(app, "/check", body);
    expect((await after.json() as { verdict: string }).verdict).toBe("allow");
  });

  it("returns health, lists cases, and reads a selected case", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const check = await postJson(app, "/check", {
      message: "How do I release on a Friday?",
      source: "api-test"
    });
    const caseId = (await check.json() as { caseId: string }).caseId;

    const health = HealthResponseSchema.parse(await (await app.request("/health")).json());
    expect(health).toMatchObject({ ok: true, mock: true, simulatedClock: true });
    const casesResponse = await app.request("/cases");
    expect(casesResponse.status).toBe(200);
    expect(await casesResponse.json()).toHaveLength(1);
    expect((await readGateTrace(app, caseId)).id).toBe(caseId);
    expect((await app.request("/cases/missing-case")).status).toBe(404);
  });

  it.each([
    { id: 13, expected: "deny" },
    { id: 14, expected: "deny" },
    { id: 15, expected: "deny" },
    { id: 16, expected: "allow" }
  ])("gate scenario $id returns $expected and persists its trace", async ({ id, expected }) => {
    const home = await newHome();
    if (id === 14 || id === 15 || id === 16) {
      const record = {
        commit: id === 14 ? "b".repeat(40) : COMMIT,
        approvedBy: "priya",
        expiresAt: id === 15
          ? "2026-12-11T15:00:00+05:30"
          : "2026-12-11T18:00:00+05:30"
      };
      await writeFile(join(home, "signoffs.json"), JSON.stringify([record]));
    }
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const response = await postJson(app, "/gate", {
      command: "git push origin main",
      commit: COMMIT
    });
    expect(response.status).toBe(200);
    const result = GateResponseSchema.parse(await response.json());
    expect(result.decision).toBe(expected);
    const record = await readGateTrace(app, result.caseId);
    expect(record.id).toBe(result.caseId);
    expect(record.response).toMatchObject({ decision: expected });
  });

  it.each([
    { name: "malformed JSON", body: "{broken", degraded: true },
    { name: "missing commit", body: JSON.stringify({ command: "git push origin main" }), degraded: true },
    { name: "null commit", body: JSON.stringify({ command: "git push origin main", commit: null }), degraded: false },
    { name: "oversized body", body: "x".repeat(65 * 1024), degraded: true }
  ])("turns $name into a traced gate denial", async ({ body, degraded }) => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const response = await app.request("/gate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body
    });
    expect(response.status).toBe(200);
    const result = GateResponseSchema.parse(await response.json());
    expect(result.decision).toBe("deny");
    const record = await readGateTrace(app, result.caseId);
    expect(record.verdict).toBe("block");
    expect(record.degraded).toBe(degraded);
  });

  it("denies and traces unreadable sign-offs and policy errors", async () => {
    const signoffHome = await newHome();
    await writeFile(join(signoffHome, "signoffs.json"), "not json");
    const appWithBadSignoffs = await createCoreApp({ environment: testEnvironment(signoffHome) });
    const signoffResponse = await postJson(appWithBadSignoffs, "/gate", {
      command: "git push origin main",
      commit: COMMIT
    });
    const signoffGate = GateResponseSchema.parse(await signoffResponse.json());
    expect(signoffGate.decision).toBe("deny");
    expect((await readGateTrace(appWithBadSignoffs, signoffGate.caseId)).degraded).toBe(true);

    const policyHome = await newHome();
    const appWithBadPolicy = await createCoreApp({
      environment: testEnvironment(policyHome),
      loadPolicies: () => { throw new Error("policy unavailable"); }
    });
    const policyResponse = await postJson(appWithBadPolicy, "/gate", {
      command: "git push origin main",
      commit: COMMIT
    });
    const policyGate = GateResponseSchema.parse(await policyResponse.json());
    expect(policyGate.decision).toBe("deny");
    expect((await readGateTrace(appWithBadPolicy, policyGate.caseId)).degraded).toBe(true);
  });

  it("caps reply turns at three and keeps the original verdict", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const check = await postJson(app, "/check", {
      message: "How do I release on a Friday?",
      source: "api-test"
    });
    const checked = await check.json() as { caseId: string; verdict: string };
    for (let index = 0; index < 4; index += 1) {
      const reply = await postJson(app, "/reply", {
        caseId: checked.caseId,
        answer: "We can wait until Monday and Priya will watch the rollback."
      });
      expect(reply.status).toBe(200);
      const result = ReplyResponseSchema.parse(await reply.json());
      expect(result.verdict).toBe(checked.verdict);
    }

    const record = await readGateTrace(app, checked.caseId);
    expect(record.turns).toHaveLength(3);
    expect(record.verdict).toBe(checked.verdict);
  });

  it("does not use the test double when mock mode is off and never adds CORS headers", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home, FRIDAY, "0") });
    const check = await postJson(app, "/check", {
      message: "How do I release on a Friday?",
      source: "api-test"
    });
    expect(check.status).toBe(503);
    const reply = await postJson(app, "/reply", { caseId: "missing", answer: "Yes." });
    expect(reply.status).toBe(503);
    const health = await app.request("/health");
    expect(health.headers.has("access-control-allow-origin")).toBe(false);

    const sources = (await readImplementationSources(fileURLToPath(new URL(".", import.meta.url)))).join("\n");
    const modelPackage = ["open", "ai"].join("");
    const importPattern = new RegExp(`(?:from\\s*|import\\s*)["']${modelPackage}(?:/|["'])`, "i");
    expect(sources).not.toMatch(importPattern);
    expect(await readFile(new URL("./gate.ts", import.meta.url), "utf8")).not.toContain("mock-model");
  });

  it("rejects malformed and oversized check and reply requests", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const malformed = await app.request("/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{broken"
    });
    expect(malformed.status).toBe(400);

    const oversized = await app.request("/reply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(65 * 1024)
    });
    expect(oversized.status).toBe(413);
  });
});
