import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EvaluationScenariosSchema,
  CaseViewSchema,
  CasesResponseSchema,
  GateResponseSchema,
  HealthResponseSchema,
  ReplyResponseSchema,
  TraceRecordSchema
} from "@recon/shared";
import { createCoreApp } from "./app.js";
import { appendTrace } from "./trace.js";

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
  return CaseViewSchema.parse(await response.json());
}

async function readLastTraceFromDisk(home: string) {
  const content = await readFile(join(home, "traces.jsonl"), "utf8");
  const lastLine = content.trim().split("\n").at(-1);
  if (!lastLine) throw new Error("No trace was written.");
  return TraceRecordSchema.parse(JSON.parse(lastLine) as unknown);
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
    const cases = CasesResponseSchema.parse(await casesResponse.json());
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      id: caseId,
      rule: {
        title: "Friday production releases need on-call sign-off",
        days: ["friday"],
        environment: "production",
        requires: "oncall_signoff"
      },
      policySource: {
        pageId: "releases",
        title: "How we release",
        sentence: "On Fridays, get a sign-off from the on-call engineer before merging."
      }
    });
    expect((await readGateTrace(app, caseId)).id).toBe(caseId);
    expect((await app.request("/cases/missing-case")).status).toBe(404);
  });

  it("returns null rule enrichment for an unknown recorded rule ID", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    await appendTrace({
      id: "unknown-rule-case",
      createdAt: FRIDAY,
      reconNow: FRIDAY,
      simulatedClock: true,
      source: "api-test",
      message: "A historical case",
      ruleIds: ["removed-rule"],
      facts: { day: "friday", commit: null, signoff: false },
      verdict: "block",
      degraded: false,
      steps: [],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      turns: []
    }, home);

    const list = CasesResponseSchema.parse(await (await app.request("/cases")).json());
    expect(list[0]).toMatchObject({
      ruleIds: ["removed-rule"],
      rule: null,
      policySource: null
    });
    expect(list[0]).not.toHaveProperty("intent");
    expect(list[0]).not.toHaveProperty("response");
    expect((await readGateTrace(app, "unknown-rule-case")).policySource).toBeNull();
  });

  it("reuses one open coaching case in the same prompt session until coaching closes", async () => {
    const home = await newHome();
    const app = await createCoreApp({ environment: testEnvironment(home) });
    const first = await postJson(app, "/check", {
      message: "How do I release on a Friday?",
      source: "user-prompt",
      sessionId: "codex-session-1"
    });
    const initial = await first.json() as { caseId: string; verdict: string };
    expect(initial.verdict).toBe("coach");

    const continuation = await postJson(app, "/check", {
      message: "What about rollback?",
      source: "user-prompt",
      sessionId: "codex-session-1"
    });
    const reused = await continuation.json() as { caseId: string; verdict: string };
    expect(reused.caseId).toBe(initial.caseId);
    expect(reused.verdict).toBe("coach");
    expect(await (await app.request("/cases")).json()).toHaveLength(1);
    expect((await readGateTrace(app, initial.caseId)).sessionId).toBe("codex-session-1");

    await postJson(app, "/reply", {
      caseId: initial.caseId,
      answer: "We can wait until Monday. Restore is the rollback plan. Priya will watch on-call over the weekend."
    });
    const afterReply = await postJson(app, "/check", {
      message: "Thanks.",
      source: "user-prompt",
      sessionId: "codex-session-1"
    });
    const fresh = await afterReply.json() as { caseId: string; verdict: string };
    expect(fresh.caseId).not.toBe(initial.caseId);
    expect(fresh.verdict).toBe("no_rule");
    expect(await (await app.request("/cases")).json()).toHaveLength(2);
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
    expect(record.modelCalls).toEqual([]);
    expect(record.facts.signoffResult).toBe(
      id === 14 ? "wrong_commit" : id === 15 ? "expired" : id === 16 ? "valid" : "none"
    );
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
    expect((await readGateTrace(appWithBadSignoffs, signoffGate.caseId)).facts.signoffResult).toBe("unreadable");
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
    expect((await readLastTraceFromDisk(policyHome)).degraded).toBe(true);
  });

  it("records not_required for a Thursday case", async () => {
    const home = await newHome();
    const app = await createCoreApp({
      environment: testEnvironment(home, "2026-12-10T16:00:00+05:30")
    });
    const response = await postJson(app, "/check", {
      message: "Push this to production now",
      source: "api-test",
      commit: COMMIT
    });
    const result = await response.json() as { caseId: string; verdict: string };
    const record = await readGateTrace(app, result.caseId);
    expect(result.verdict).toBe("allow");
    expect(record.facts.signoffResult).toBe("not_required");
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

  it("fails startup in live mode when the API key is missing", async () => {
    const home = await newHome();
    await expect(createCoreApp({ environment: testEnvironment(home, FRIDAY, "0") }))
      .rejects.toThrow("OPENAI_API_KEY is required in live mode");
    const unsetMock = { ...testEnvironment(home, FRIDAY), RECON_MOCK_LLM: undefined };
    await expect(createCoreApp({ environment: unsetMock }))
      .rejects.toThrow("OPENAI_API_KEY is required in live mode");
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
