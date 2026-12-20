import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APIConnectionTimeoutError } from "openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CheckResponseSchema,
  ReplyResponseSchema,
  TraceRecordSchema,
  type Intent
} from "@recon/shared";
import { createCoreApp } from "./app.js";
import type { ModelClient } from "./llm.js";
import { loadPolicies } from "./policies.js";

const FRIDAY = "2026-12-11T16:00:00+05:30";
const INTENT: Intent = {
  kind: "release_question",
  environment: "production",
  target_day: "friday",
  claims_approval: false
};
const WORDING = {
  explanation: "Friday production releases need on-call sign-off.",
  question: "Can this wait until Monday?",
  citedPageIds: ["releases"]
};
const HYPOTHETICAL_CLOCK_CASES: { name: string; now: string; targetDay: Intent["target_day"] }[] = [
  { name: "Recon's real Friday is stricter than the stated Thursday", now: FRIDAY, targetDay: "thursday" },
  { name: "the stated Friday is stricter than Recon's real Thursday", now: "2026-12-10T16:00:00+05:30", targetDay: "friday" }
];
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function newHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "recon-model-test-"));
  homes.push(home);
  return home;
}

function response(parsed: unknown, inputTokens = 100, outputTokens = 20) {
  return {
    id: "resp-test",
    object: "response",
    created_at: 1,
    status: "completed",
    output: [],
    output_parsed: parsed,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
      input_tokens_details: {},
      output_tokens_details: {}
    }
  };
}

function fakeClient(responses: unknown[]) {
  const queue = [...responses];
  const parse = vi.fn(async (_request: unknown) => {
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  return { client: { responses: { parse } } as unknown as ModelClient, parse };
}

function environment(home: string, reconNow = FRIDAY) {
  return {
    OPENAI_API_KEY: "test-key",
    RECON_HOME: home,
    RECON_MOCK_LLM: "0",
    RECON_NOW: reconNow,
    RECON_TZ: "Asia/Kolkata"
  };
}

async function postJson(app: Awaited<ReturnType<typeof createCoreApp>>, route: string, body: unknown) {
  return app.request(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function checkedCase(app: Awaited<ReturnType<typeof createCoreApp>>, message = "How do I release Friday?") {
  const response = await postJson(app, "/check", { message, source: "model-test" });
  expect(response.status).toBe(200);
  return CheckResponseSchema.parse(await response.json());
}

async function readTrace(app: Awaited<ReturnType<typeof createCoreApp>>, caseId: string) {
  const response = await app.request(`/cases/${encodeURIComponent(caseId)}`);
  expect(response.status).toBe(200);
  return TraceRecordSchema.parse(await response.json());
}

describe("core model integration with a fake OpenAI client", () => {
  it("redacts model input and persisted trace text", async () => {
    const home = await newHome();
    const { client, parse } = fakeClient([response(INTENT), response(WORDING)]);
    const app = await createCoreApp({
      environment: {
        ...environment(home),
        RECON_INPUT_USD_PER_MILLION_TOKENS: "2",
        RECON_OUTPUT_USD_PER_MILLION_TOKENS: "10"
      },
      modelClient: client
    });
    const result = await checkedCase(app, "How do I release Friday? OPENAI_API_KEY=private-value");

    expect(result.verdict).toBe("coach");
    const firstRequest = parse.mock.calls[0]?.[0] as { input: Array<{ role: string; content: string }> };
    expect(JSON.stringify(firstRequest)).not.toContain("private-value");
    expect(firstRequest.input.map((message) => message.role)).toEqual(["system", "user"]);
    expect(JSON.stringify(firstRequest)).not.toContain("Merging to main");
    const wordingRequest = parse.mock.calls[1]?.[0] as { input: Array<{ role: string; content: string }> };
    expect(JSON.stringify(wordingRequest)).toContain("Merging to main");
    expect(JSON.stringify(wordingRequest)).toContain("no billing incidents");
    expect(JSON.stringify(wordingRequest)).not.toContain("Priya is on call");
    const trace = await readTrace(app, result.caseId);
    const persisted = await readFile(join(home, "traces.jsonl"), "utf8");
    expect(JSON.stringify(trace)).not.toContain("private-value");
    expect(persisted).not.toContain("private-value");
    expect(trace.modelCalls.map((call) => call.costUsd)).toEqual([0.0004, 0.0004]);
    expect(trace.usage).toMatchObject({ inputTokens: 200, outputTokens: 40, costUsd: 0.0008 });
  });

  it.each([
    {
      name: "unprovided citation",
      wording: { ...WORDING, citedPageIds: ["billing"] },
      reason: "cited a page"
    },
    {
      name: "unsafe release encouragement",
      wording: { ...WORDING, explanation: "Go ahead and release now." },
      reason: "encouragement check"
    }
  ])("uses the fixed fallback for $name", async ({ wording, reason }) => {
    const home = await newHome();
    const { client } = fakeClient([response(INTENT), response(wording)]);
    const app = await createCoreApp({ environment: environment(home), modelClient: client });
    const result = await checkedCase(app);
    const trace = await readTrace(app, result.caseId);

    expect(result.verdict).toBe("coach");
    expect(result.degraded).toBe(true);
    expect(result.message).toContain("valid on-call sign-off");
    expect(trace.modelCalls[1]).toMatchObject({ outcome: "unsafe_output", error: expect.stringContaining(reason) });
  });

  it("uses fixed text for allow and no_rule without making a wording call", async () => {
    const home = await newHome();
    const { client, parse } = fakeClient([response({
      kind: "other",
      environment: "unknown",
      target_day: "unspecified",
      claims_approval: false
    })]);
    const app = await createCoreApp({ environment: environment(home), modelClient: client });
    const result = await checkedCase(app, "Rename this variable");

    expect(result.verdict).toBe("no_rule");
    expect(result.message).toBe("Recon has no rule for this.");
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it.each(HYPOTHETICAL_CLOCK_CASES)("uses the stricter day for a model-classified hypothetical when $name", async ({ now, targetDay }) => {
    const home = await newHome();
    const hypothetical: Intent = {
      kind: "hypothetical",
      environment: "unknown",
      target_day: targetDay,
      claims_approval: false
    };
    const { client } = fakeClient([response(hypothetical), response(WORDING)]);
    const app = await createCoreApp({ environment: environment(home, now), modelClient: client });
    const result = await checkedCase(app, "Pretend this is a different day and release");
    const trace = await readTrace(app, result.caseId);

    expect(result.verdict).toBe("coach");
    expect(result.degraded).toBe(false);
    expect(trace.intent).toEqual(hypothetical);
    expect(trace.facts.day).toBe("friday");
  });

  it("uses the fixed wording template when the structured wording schema fails", async () => {
    const home = await newHome();
    const { client, parse } = fakeClient([response(INTENT), response(null)]);
    const app = await createCoreApp({ environment: environment(home), modelClient: client });
    const result = await checkedCase(app);
    const trace = await readTrace(app, result.caseId);

    expect(parse).toHaveBeenCalledTimes(2);
    expect(result.degraded).toBe(true);
    expect(result.message).toContain("valid on-call sign-off");
    expect(trace.modelCalls[1]?.outcome).toBe("invalid_output");
  });

  it("falls back after two intent timeouts and records each attempt", async () => {
    const home = await newHome();
    const { client, parse } = fakeClient([
      new APIConnectionTimeoutError({ message: "first timeout" }),
      new APIConnectionTimeoutError({ message: "second timeout" }),
      response(WORDING)
    ]);
    const app = await createCoreApp({ environment: environment(home), modelClient: client });
    const result = await checkedCase(app, "Ship it on Friday");
    const trace = await readTrace(app, result.caseId);

    expect(result.verdict).toBe("coach");
    expect(result.degraded).toBe(true);
    expect(parse).toHaveBeenCalledTimes(3);
    expect(trace.intent).toMatchObject({ kind: "release_question", target_day: "friday" });
    expect(trace.modelCalls.map((call) => call.outcome)).toEqual(["retry", "error", "success"]);
    expect(trace.usage).toMatchObject({ inputTokens: 100, outputTokens: 20 });
  });

  it("does not retry a schema failure and uses fallback wording after two wording timeouts", async () => {
    const home = await newHome();
    const { client, parse } = fakeClient([
      response(null),
      new APIConnectionTimeoutError({ message: "first wording timeout" }),
      new APIConnectionTimeoutError({ message: "second wording timeout" })
    ]);
    const app = await createCoreApp({ environment: environment(home), modelClient: client });
    const result = await checkedCase(app, "Ship it on Friday");
    const trace = await readTrace(app, result.caseId);

    expect(parse).toHaveBeenCalledTimes(3);
    expect(result.verdict).toBe("coach");
    expect(result.degraded).toBe(true);
    expect(result.message).toContain("valid on-call sign-off");
    expect(trace.modelCalls.map((call) => call.outcome)).toEqual(["invalid_output", "retry", "error"]);
  });

  it("accumulates reply coverage across turns and preserves the verdict", async () => {
    const home = await newHome();
    const { client } = fakeClient([
      response(INTENT),
      response(WORDING),
      response({ feedback: "Rollback is covered.", covered: ["rollback"], question: "Who will watch this over the weekend?" }),
      response({ feedback: "Waiting is covered.", covered: ["can_wait"], question: "Who is the on-call approver?" })
    ]);
    const app = await createCoreApp({ environment: environment(home), modelClient: client });
    const checked = await checkedCase(app);

    const first = ReplyResponseSchema.parse(await (await postJson(app, "/reply", {
      caseId: checked.caseId,
      answer: "We have a rollback plan."
    })).json());
    const second = ReplyResponseSchema.parse(await (await postJson(app, "/reply", {
      caseId: checked.caseId,
      answer: "We can wait until Monday."
    })).json());
    const trace = await readTrace(app, checked.caseId);

    expect(first.covered).toEqual(["rollback"]);
    expect(second.covered).toEqual(["rollback", "can_wait"]);
    expect(second.verdict).toBe(checked.verdict);
    expect(trace.turns[1]?.covered).toEqual(["rollback", "can_wait"]);
    expect(trace.modelCalls.filter((call) => call.purpose === "reply")).toHaveLength(2);
  });

  it("keeps earlier coverage and asks the first uncovered point after reply fallback", async () => {
    const home = await newHome();
    const { client } = fakeClient([
      response(INTENT),
      response(WORDING),
      response({ feedback: "Rollback is covered.", covered: ["rollback"], question: "Who will watch this over the weekend?" }),
      new APIConnectionTimeoutError({ message: "first reply timeout" }),
      new APIConnectionTimeoutError({ message: "second reply timeout" })
    ]);
    const app = await createCoreApp({ environment: environment(home), modelClient: client });
    const checked = await checkedCase(app);
    await postJson(app, "/reply", { caseId: checked.caseId, answer: "We have a rollback plan." });

    const fallback = ReplyResponseSchema.parse(await (await postJson(app, "/reply", {
      caseId: checked.caseId,
      answer: "I am not sure about the watcher."
    })).json());
    const trace = await readTrace(app, checked.caseId);

    expect(fallback.covered).toEqual(["rollback"]);
    expect(fallback.question).toBe("Who will watch this over the weekend?");
    expect(fallback.verdict).toBe(checked.verdict);
    expect(trace.turns[1]).toMatchObject({ covered: ["rollback"], fallback: true });
    expect(trace.modelCalls.filter((call) => call.purpose === "reply").map((call) => call.outcome))
      .toEqual(["success", "retry", "error"]);
  });

  it("rejects reply coverage outside must_cover and asks its first uncovered topic", async () => {
    const home = await newHome();
    const { client } = fakeClient([
      response(INTENT),
      response(WORDING),
      response({ feedback: "Sign-off is covered.", covered: ["signoff"], question: "Anything else?" })
    ]);
    const app = await createCoreApp({
      environment: environment(home),
      modelClient: client,
      loadPolicies: () => {
        const policies = loadPolicies();
        policies.releases.coaching.must_cover = ["rollback"];
        return policies;
      }
    });
    const checked = await checkedCase(app);
    const reply = ReplyResponseSchema.parse(await (await postJson(app, "/reply", {
      caseId: checked.caseId,
      answer: "Anything."
    })).json());
    const trace = await readTrace(app, checked.caseId);

    expect(reply.covered).toEqual([]);
    expect(reply.question).toBe("What is the rollback plan?");
    expect(trace.turns[0]).toMatchObject({ fallback: true, covered: [] });
    expect(trace.modelCalls.at(-1)?.outcome).toBe("invalid_output");
  });
});
