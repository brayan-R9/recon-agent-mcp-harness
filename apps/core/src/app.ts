import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  CheckRequestSchema,
  CheckResponseSchema,
  CaseIdSchema,
  CasesResponseSchema,
  ErrorResponseSchema,
  HealthResponseSchema,
  ReplyRequestSchema,
  ReplyResponseSchema,
  type SignoffRecord,
  type CoachingTopic,
  type Intent,
  type TraceRecord
} from "@recon/shared";
import { readReconClock, type SystemClock } from "./clock.js";
import { decide } from "./decide.js";
import { registerGateRoute, requestBodyLimit } from "./gate.js";
import { getReconHome, type ReconEnvironment } from "./paths.js";
import { loadPolicies, type LoadedPolicies } from "./policies.js";
import { readSignoffs } from "./signoffs.js";
import { appendTrace, readTraces, replaceTrace, redactSecrets } from "./trace.js";

export interface CoreAppOptions {
  environment?: ReconEnvironment;
  systemNow?: SystemClock;
  loadPolicies?: () => LoadedPolicies;
  readSignoffs?: () => ReturnType<typeof readSignoffs>;
}

export async function createCoreApp(options: CoreAppOptions = {}): Promise<Hono> {
  const environment = options.environment ?? process.env;
  const clock = readReconClock(environment, options.systemNow);
  const reconHome = getReconHome(environment);
  const loadPolicyPages = options.loadPolicies ?? loadPolicies;
  const getSignoffs = options.readSignoffs ?? (() => readSignoffs(reconHome));
  const mockModel = environment.RECON_MOCK_LLM === "1"
    ? await import("./mock-model.js")
    : null;
  const app = new Hono();
  const gateDependencies = {
    clock,
    reconHome,
    loadPolicies: loadPolicyPages,
    readSignoffs: getSignoffs
  };

  app.onError((_error, context) => context.json(errorBody("Internal server error."), 500));
  app.notFound((context) => context.json(errorBody("Route not found."), 404));
  app.use("*", requestBodyLimit(gateDependencies));

  app.get("/health", (context) => {
    const result = HealthResponseSchema.parse({
      ok: true,
      now: clock.now().toISOString(),
      simulatedClock: clock.simulated,
      model: environment.RECON_MODEL || "gpt-6-luna",
      mock: environment.RECON_MOCK_LLM === "1"
    });
    return context.json(result);
  });

  app.get("/cases", async (context) => context.json(CasesResponseSchema.parse((await readTraces(reconHome)).reverse())));

  app.get("/cases/:id", async (context) => {
    const caseId = CaseIdSchema.safeParse(context.req.param("id"));
    if (!caseId.success) return context.json(errorBody("Case not found."), 404);
    const record = (await readTraces(reconHome)).find((candidate) => candidate.id === caseId.data);
    if (!record) return context.json({ error: "Case not found." }, 404);
    return context.json(record);
  });

  app.post("/check", async (context) => {
      const rawBody = await parseJson(context);
      if (!rawBody.ok) return context.json(errorBody("Request body must be valid JSON."), 400);
      const parsed = CheckRequestSchema.safeParse(rawBody.value);
      if (!parsed.success) return context.json(errorBody("Invalid check request."), 400);
      if (!mockModel) return context.json(errorBody("The model provider is unavailable in this milestone."), 503);

      const request = parsed.data;
      const now = clock.now();
      const startedAt = performance.now();
      const safeMessage = redactSecrets(request.message);
      const intent: Intent = mockModel.classifyWithMock(safeMessage);
      const steps: TraceRecord["steps"] = [{
        name: "intent",
        ok: true,
        ms: elapsedMs(startedAt),
        detail: "Deterministic test double classified the request."
      }];

      let policies: LoadedPolicies;
      try {
        policies = loadPolicyPages();
      } catch {
        return context.json(errorBody("Release policy is unavailable."), 503);
      }
      const signoffStartedAt = performance.now();
      let signoffs: SignoffRecord[];
      let degraded = false;
      try {
        signoffs = await getSignoffs();
        steps.push({ name: "signoffs", ok: true, ms: elapsedMs(signoffStartedAt), detail: "Sign-off file read." });
      } catch (error) {
        signoffs = [];
        degraded = true;
        steps.push({
          name: "signoffs",
          ok: false,
          ms: elapsedMs(signoffStartedAt),
          detail: errorMessage(error)
        });
      }

      const decisionStartedAt = performance.now();
      const decision = decide({
        intent,
        rules: policies.rules,
        now,
        timeZone: clock.timeZone,
        commit: request.commit ?? null,
        signoffs
      });
      steps.push({ name: "decide", ok: true, ms: elapsedMs(decisionStartedAt), detail: `Verdict: ${decision.verdict}.` });

      const wording = decision.verdict === "coach" || decision.verdict === "block"
        ? mockModel.writeMockWording(decision.verdict, decision.rule !== null)
        : fixedWording(decision.verdict);
      const caseId = randomUUID();
      const response = CheckResponseSchema.parse({
        caseId,
        verdict: decision.verdict,
        rule: decision.rule,
        source: redactSecrets(request.source),
        message: wording.explanation,
        question: wording.question,
        degraded
      });

      const record = {
        id: caseId,
        createdAt: now.toISOString(),
        reconNow: now.toISOString(),
        simulatedClock: clock.simulated,
        source: request.source,
        message: request.message,
        intent,
        ruleIds: decision.rule === null ? [] : [decision.rule.id],
        facts: decision.facts,
        verdict: decision.verdict,
        response: { explanation: wording.explanation, question: wording.question, citedPageIds: wording.citedPageIds },
        degraded,
        steps,
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
        turns: []
      } satisfies TraceRecord;
      await appendTrace(record, reconHome);
      return context.json(response);
  });

  app.post("/reply", async (context) => {
      const rawBody = await parseJson(context);
      if (!rawBody.ok) return context.json(errorBody("Request body must be valid JSON."), 400);
      const parsed = ReplyRequestSchema.safeParse(rawBody.value);
      if (!parsed.success) return context.json(errorBody("Invalid reply request."), 400);
      if (!mockModel) return context.json(errorBody("The model provider is unavailable in this milestone."), 503);

      const records = await readTraces(reconHome);
      const record = records.find((candidate) => candidate.id === parsed.data.caseId);
      if (!record) return context.json(errorBody("Case not found."), 404);
      if (record.turns.length >= 3) {
        return context.json(ReplyResponseSchema.parse({
          feedback: "The coaching conversation has reached its three-turn limit.",
          covered: [],
          question: "",
          verdict: record.verdict
        }));
      }

      let policies: LoadedPolicies;
      try {
        policies = loadPolicyPages();
      } catch {
        return context.json(errorBody("Release policy is unavailable."), 503);
      }
      const requiredTopics: CoachingTopic[] = policies.releases.coaching.must_cover;
      const answer = redactSecrets(parsed.data.answer);
      const reply = mockModel.replyWithMock(answer, requiredTopics);
      const response = ReplyResponseSchema.parse({ ...reply, verdict: record.verdict });
      await replaceTrace({
        ...record,
        turns: [...record.turns, {
          answer,
          feedback: reply.feedback,
          covered: reply.covered,
          question: reply.question
        }]
      }, reconHome);
      return context.json(response);
  });

  registerGateRoute(app, gateDependencies);

  return app;
}

async function parseJson(context: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await context.req.json() as unknown };
  } catch {
    return { ok: false };
  }
}

function errorBody(message: string) {
  return ErrorResponseSchema.parse({ error: message });
}

function fixedWording(verdict: TraceRecord["verdict"]): { explanation: string; question: string; citedPageIds: string[] } {
  if (verdict === "no_rule") {
    return { explanation: "Recon has no rule for this.", question: "", citedPageIds: [] };
  }
  return { explanation: "The loaded release policy allows this request.", question: "", citedPageIds: ["releases"] };
}

function elapsedMs(startedAt: number): number {
  return Math.max(0, performance.now() - startedAt);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
