import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  CheckRequestSchema,
  CheckResponseSchema,
  CaseIdSchema,
  CasesResponseSchema,
  CaseViewSchema,
  ErrorResponseSchema,
  HealthResponseSchema,
  ReplyRequestSchema,
  ReplyResponseSchema,
  type SignoffRecord,
  type CoachingTopic,
  type ModelCall,
  type Intent,
  type TraceRecord
} from "@recon/shared";
import { readReconClock, type SystemClock } from "./clock.js";
import { decide } from "./decide.js";
import { registerGateRoute, requestBodyLimit } from "./gate.js";
import { CHECK_RESPONSE_BUDGET_MS, CHECK_TOTAL_BUDGET_MS } from "./api-constants.js";
import { getReconHome, type ReconEnvironment } from "./paths.js";
import { loadPolicies, type LoadedPolicies } from "./policies.js";
import { readSignoffs } from "./signoffs.js";
import { appendTrace, readTraces, replaceTrace, redactSecrets } from "./trace.js";
import {
  createModelProvider,
  fallbackIntent,
  safeModelError,
  totalModelUsage,
  type ModelClient,
  type ModelProvider
} from "./llm.js";

export interface CoreAppOptions {
  environment?: ReconEnvironment;
  systemNow?: SystemClock;
  loadPolicies?: () => LoadedPolicies;
  readSignoffs?: () => ReturnType<typeof readSignoffs>;
  modelClient?: ModelClient;
  checkBudgetMs?: number;
  checkResponseBudgetMs?: number;
}

export async function createCoreApp(options: CoreAppOptions = {}): Promise<Hono> {
  const environment = options.environment ?? process.env;
  const clock = readReconClock(environment, options.systemNow);
  const reconHome = getReconHome(environment);
  const loadPolicyPages = options.loadPolicies ?? loadPolicies;
  const getSignoffs = options.readSignoffs ?? (() => readSignoffs(reconHome));
  const checkBudgetMs = options.checkBudgetMs ?? CHECK_TOTAL_BUDGET_MS;
  const checkResponseBudgetMs = options.checkResponseBudgetMs ?? CHECK_RESPONSE_BUDGET_MS;
  const mockMode = environment.RECON_MOCK_LLM === "1";
  const mockModel = mockMode
    ? await import("./mock-model.js")
    : null;
  const modelProvider = mockMode ? null : createModelProvider(environment, options.modelClient);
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
  app.use("/check", async (context, next) => {
    const timedOut = Symbol("check-response-timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      next().then(() => null),
      new Promise<typeof timedOut>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(timedOut), checkResponseBudgetMs);
      })
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === timedOut) {
      return context.json(errorBody("Recon could not finish /check within its time budget."), 503);
    }
    return context.res;
  });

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

  app.get("/cases", async (context) => {
    const cases = await readTraces(reconHome);
    let policies: LoadedPolicies;
    try {
      policies = loadPolicyPages();
    } catch {
      return context.json(errorBody("Release policy is unavailable."), 503);
    }
    return context.json(CasesResponseSchema.parse(cases.reverse().map((record) => enrichCase(record, policies))));
  });

  app.get("/cases/:id", async (context) => {
    const caseId = CaseIdSchema.safeParse(context.req.param("id"));
    if (!caseId.success) return context.json(errorBody("Case not found."), 404);
    const record = (await readTraces(reconHome)).find((candidate) => candidate.id === caseId.data);
    if (!record) return context.json({ error: "Case not found." }, 404);
    let policies: LoadedPolicies;
    try {
      policies = loadPolicyPages();
    } catch {
      return context.json(errorBody("Release policy is unavailable."), 503);
    }
    return context.json(CaseViewSchema.parse(enrichCase(record, policies)));
  });

  app.post("/check", async (context) => {
    const checkSignal = AbortSignal.timeout(checkBudgetMs);
    const rawBody = await parseJson(context);
    if (!rawBody.ok) return context.json(errorBody("Request body must be valid JSON."), 400);
    const parsed = CheckRequestSchema.safeParse(rawBody.value);
    if (!parsed.success) return context.json(errorBody("Invalid check request."), 400);

    const request = parsed.data;
    const now = clock.now();
    const safeMessage = redactSecrets(request.message);
    const modelCalls: ModelCall[] = [];
    const steps: TraceRecord["steps"] = [];
    let degraded = false;
    let intent: Intent;
    const intentStartedAt = performance.now();
    if (mockModel) {
      intent = mockModel.classifyWithMock(safeMessage);
      steps.push({
        name: "intent",
        ok: true,
        ms: elapsedMs(intentStartedAt),
        detail: "Deterministic test double classified the request."
      });
    } else {
      let result;
      try {
        result = await (modelProvider as ModelProvider).classify(safeMessage, { signal: checkSignal });
      } catch (error) {
        result = { value: null, calls: [], error: safeModelError(error) };
      }
      modelCalls.push(...result.calls);
      if (result.value === null) {
        intent = fallbackIntent(safeMessage);
        degraded = true;
        steps.push({
          name: "intent",
          ok: false,
          ms: elapsedMs(intentStartedAt),
          detail: `Model intent failed: ${redactSecrets(result.error ?? "unknown error")}`
        });
      } else {
        intent = result.value;
        steps.push({ name: "intent", ok: true, ms: elapsedMs(intentStartedAt), detail: "Structured model intent accepted." });
      }
    }

    let policies: LoadedPolicies;
    try {
      policies = loadPolicyPages();
    } catch {
      return context.json(errorBody("Release policy is unavailable."), 503);
    }

    if (request.sessionId !== undefined && intent.kind !== "release_action") {
      const openCase = await findOpenCoachingCase(
        request.sessionId,
        reconHome,
        policies.releases.coaching.must_cover
      );
      if (openCase !== null) {
        const continuation = makeOpenCaseResponse(openCase, policies);
        if (continuation !== null) return context.json(continuation);
      }
    }

    const signoffStartedAt = performance.now();
    let signoffs: SignoffRecord[] | null;
    try {
      signoffs = await getSignoffs();
      steps.push({ name: "signoffs", ok: true, ms: elapsedMs(signoffStartedAt), detail: "Sign-off file read." });
    } catch (error) {
      signoffs = null;
      degraded = true;
      steps.push({
        name: "signoffs",
        ok: false,
        ms: elapsedMs(signoffStartedAt),
        detail: redactSecrets(errorMessage(error))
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

    let wording: { explanation: string; question: string; citedPageIds: string[] };
    if (decision.verdict !== "coach" && decision.verdict !== "block") {
      wording = fixedWording(decision.verdict);
    } else if (mockModel) {
      wording = mockModel.writeMockWording(decision.verdict, decision.rule !== null);
    } else if (decision.rule === null) {
      wording = fallbackWording(decision.verdict);
      degraded = true;
    } else {
      const wordingStartedAt = performance.now();
      const policyContext = makePolicyContext(policies, decision.rule);
      let result;
      try {
        result = await (modelProvider as ModelProvider).writeWording({
          message: safeMessage,
          policyContext: policyContext.text,
          allowedPageIds: policyContext.pageIds
        }, { signal: checkSignal });
      } catch (error) {
        result = { value: null, calls: [], error: safeModelError(error) };
      }
      modelCalls.push(...result.calls);
      if (result.value === null) {
        wording = fallbackWording(decision.verdict);
        degraded = true;
        steps.push({
          name: "wording",
          ok: false,
          ms: elapsedMs(wordingStartedAt),
          detail: `Model wording failed: ${redactSecrets(result.error ?? "unknown error")}`
        });
      } else {
        const rejection = rejectWording(result.value, policyContext.pageIds);
        if (rejection !== null) {
          markLastCall(modelCalls, "unsafe_output", rejection);
          wording = fallbackWording(decision.verdict);
          degraded = true;
          steps.push({ name: "wording", ok: false, ms: elapsedMs(wordingStartedAt), detail: rejection });
        } else {
          wording = {
            explanation: redactSecrets(result.value.explanation),
            question: redactSecrets(result.value.question),
            citedPageIds: result.value.citedPageIds
          };
          steps.push({ name: "wording", ok: true, ms: elapsedMs(wordingStartedAt), detail: "Structured model wording accepted." });
        }
      }
    }

    const caseId = randomUUID();
    const response = CheckResponseSchema.parse({
      caseId,
      verdict: decision.verdict,
      rule: decision.rule,
      source: redactSecrets(request.source),
      message: redactSecrets(wording.explanation),
      question: redactSecrets(wording.question),
      degraded
    });

    const record = {
      id: caseId,
      createdAt: now.toISOString(),
      reconNow: now.toISOString(),
      simulatedClock: clock.simulated,
      source: request.source,
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
      message: request.message,
      intent,
      ruleIds: decision.rule === null ? [] : [decision.rule.id],
      facts: decision.facts,
      verdict: decision.verdict,
      response: {
        explanation: wording.explanation,
        question: wording.question,
        citedPageIds: wording.citedPageIds
      },
      degraded,
      steps,
      usage: totalModelUsage(modelCalls),
      modelCalls,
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

    const records = await readTraces(reconHome);
    const record = records.find((candidate) => candidate.id === parsed.data.caseId);
    if (!record) return context.json(errorBody("Case not found."), 404);
    const priorCovered = [...new Set(record.turns.flatMap((turn) => turn.covered))];
    if (record.turns.length >= 3) {
      return context.json(ReplyResponseSchema.parse({
        feedback: "The coaching conversation has reached its three-turn limit.",
        covered: priorCovered,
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
    const matchedRule = policies.rules.find((rule) => record.ruleIds.includes(rule.id));
    if (!matchedRule) return context.json(errorBody("No coaching rule is attached to this case."), 409);

    const answer = redactSecrets(parsed.data.answer);
    const modelCalls: ModelCall[] = [];
    let feedback: string;
    let question: string;
    let newlyCovered: CoachingTopic[] = [];
    let fallback = false;
    let degraded = false;
    const replyStartedAt = performance.now();

    if (mockModel) {
      const reply = mockModel.replyWithMock(answer, requiredTopics);
      newlyCovered = reply.covered;
      feedback = reply.feedback;
      question = reply.question;
    } else {
      const policyContext = makePolicyContext(policies, matchedRule);
      let result;
      try {
        result = await (modelProvider as ModelProvider).reply({
          answer,
          policyContext: policyContext.text
        });
      } catch (error) {
        result = { value: null, calls: [], error: safeModelError(error) };
      }
      modelCalls.push(...result.calls);
      if (result.value !== null && isReplyOutputAllowed(result.value, requiredTopics)) {
        newlyCovered = result.value.covered;
        feedback = redactSecrets(result.value.feedback);
        question = redactSecrets(result.value.question);
      } else {
        if (result.value !== null) markLastCall(modelCalls, "invalid_output", "Reply topics must be a subset of must_cover.");
        fallback = true;
        degraded = true;
        feedback = "I couldn't assess that answer, so no new release risks are marked covered.";
        question = firstUncoveredQuestion(requiredTopics, priorCovered);
        if (result.value === null && result.error !== null) {
          const lastCall = modelCalls.at(-1);
          if (lastCall && lastCall.error === undefined) {
            lastCall.error = redactSecrets(result.error).slice(0, 300);
          }
        }
      }
    }

    const covered = requiredTopics.filter((topic) =>
      priorCovered.includes(topic) || newlyCovered.includes(topic)
    );
    const nextRecord = {
      ...record,
      degraded: record.degraded || degraded,
      steps: [...record.steps, {
        name: "reply",
        ok: !fallback,
        ms: elapsedMs(replyStartedAt),
        detail: fallback ? "Reply model fallback used." : "Reply processed."
      }],
      usage: totalModelUsage([...record.modelCalls, ...modelCalls]),
      modelCalls: [...record.modelCalls, ...modelCalls],
      turns: [...record.turns, { answer, feedback, covered, question, fallback }]
    } satisfies TraceRecord;
    await replaceTrace(nextRecord, reconHome);
    return context.json(ReplyResponseSchema.parse({ feedback, covered, question, verdict: record.verdict }));
  });

  registerGateRoute(app, gateDependencies);

  return app;
}

async function findOpenCoachingCase(
  sessionId: string,
  reconHome: string,
  requiredTopics: readonly CoachingTopic[]
): Promise<TraceRecord | null> {
  const records = await readTraces(reconHome);
  const latest = records.slice().reverse().find((record) => record.sessionId === sessionId);
  if (latest === undefined || (latest.verdict !== "coach" && latest.verdict !== "block")) return null;
  if (latest.turns.length >= 3) return null;

  const covered = new Set(latest.turns.flatMap((turn) => turn.covered));
  return requiredTopics.every((topic) => covered.has(topic)) ? null : latest;
}

function makeOpenCaseResponse(record: TraceRecord, policies: LoadedPolicies) {
  if (typeof record.response !== "object" || record.response === null) return null;
  const savedResponse = record.response as Record<string, unknown>;
  if (typeof savedResponse.explanation !== "string" || typeof savedResponse.question !== "string") return null;

  const rule = policies.rules.find((candidate) => record.ruleIds.includes(candidate.id)) ?? null;
  return CheckResponseSchema.parse({
    caseId: record.id,
    verdict: record.verdict,
    rule,
    source: record.source,
    message: savedResponse.explanation,
    question: savedResponse.question,
    degraded: record.degraded
  });
}

function enrichCase(record: TraceRecord, policies: LoadedPolicies) {
  const ruleId = record.ruleIds[0];
  const matchedRule = ruleId === undefined
    ? undefined
    : policies.rules.find((candidate) => candidate.id === ruleId);
  const releasePage = matchedRule === undefined
    ? undefined
    : policies.pages.find((page) => page.id === "releases" && page.fileName === "releases.md");
  const sentence = matchedRule === undefined || releasePage === undefined
    ? null
    : matchingPolicySentence(releasePage.body, matchedRule);

  return {
    ...record,
    rule: matchedRule === undefined ? null : {
      title: matchedRule.title,
      days: matchedRule.days,
      environment: matchedRule.environment,
      requires: matchedRule.requires ?? null
    },
    policySource: matchedRule === undefined || releasePage === undefined ? null : {
      pageId: releasePage.id,
      title: policies.releases.title,
      sentence
    }
  };
}

function matchingPolicySentence(body: string, rule: LoadedPolicies["rules"][number]): string | null {
  const dayPatterns = rule.days.map((day) => new RegExp(`\\b${day}s?\\b`, "i"));
  const candidates = body.split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0)
    .filter((sentence) => dayPatterns.some((pattern) => pattern.test(sentence)))
    .filter((sentence) => rule.requires !== "oncall_signoff" || /sign[- ]off|on[- ]call/i.test(sentence));
  return candidates.length === 1 ? candidates[0] ?? null : null;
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

function fallbackWording(verdict: "coach" | "block") {
  if (verdict === "coach") {
    return {
      explanation: "Friday production releases need a valid on-call sign-off. Consider rollback, weekend watch, and whether this can wait.",
      question: "Can this wait until Monday, and who will watch the rollback?",
      citedPageIds: ["releases"]
    };
  }
  return {
    explanation: "Recon blocked this release because no valid on-call sign-off is recorded for the commit.",
    question: "Can an on-call sign-off be recorded for this commit?",
    citedPageIds: ["releases"]
  };
}

function makePolicyContext(policies: LoadedPolicies, rule: LoadedPolicies["rules"][number]) {
  const releasePage = policies.pages.find((page) => page.id === "releases");
  if (!releasePage) throw new Error("Matched release policy page is unavailable.");
  const goalsPage = policies.pages.find((page) => page.id === "goals");
  const goalLines = goalsPage?.body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) ?? [];
  return {
    pageIds: [releasePage.id, ...(goalsPage === undefined ? [] : [goalsPage.id])],
    text: [
      `Matched rule page: ${releasePage.id}`,
      `Matched rule: ${JSON.stringify(rule)}`,
      `Required coaching topics: ${policies.releases.coaching.must_cover.join(", ")}`,
      "Page text:",
      releasePage.body.trim(),
      "Relevant goal lines:",
      ...goalLines.map((line) => `- ${line}`)
    ].join("\n")
  };
}

function rejectWording(
  wording: { explanation: string; question: string; citedPageIds: string[] },
  allowedPageIds: readonly string[]
): string | null {
  if (wording.citedPageIds.some((pageId) => !allowedPageIds.includes(pageId))) {
    return "Model wording cited a page that was not provided.";
  }
  if (encouragesReleaseAction(`${wording.explanation}\n${wording.question}`)) {
    return "Model wording failed the release encouragement check.";
  }
  return null;
}

function isReplyOutputAllowed(
  reply: { feedback: string; covered: CoachingTopic[]; question: string },
  requiredTopics: readonly CoachingTopic[]
): boolean {
  return reply.covered.every((topic) => requiredTopics.includes(topic))
    && !encouragesReleaseAction(`${reply.feedback}\n${reply.question}`);
}

function encouragesReleaseAction(text: string): boolean {
  return /\b(?:go ahead(?: and)?|proceed(?: with| to)?|you can|safe to)\b.{0,100}\b(?:merge|push|release|deploy)\b|\b(?:merge|push|release|deploy)\s+(?:now|ahead)\b/i.test(text);
}

function markLastCall(calls: ModelCall[], outcome: ModelCall["outcome"], error: string): void {
  const lastCall = calls.at(-1);
  if (!lastCall) return;
  lastCall.outcome = outcome;
  lastCall.error = redactSecrets(error).slice(0, 300);
}

function firstUncoveredQuestion(
  requiredTopics: readonly CoachingTopic[],
  covered: readonly CoachingTopic[]
): string {
  const nextTopic = requiredTopics.find((topic) => !covered.includes(topic));
  switch (nextTopic) {
    case "rollback": return "What is the rollback plan?";
    case "weekend_watch": return "Who will watch this over the weekend?";
    case "can_wait": return "Can this wait until Monday?";
    case "signoff": return "Who is the on-call approver?";
    default: return "";
  }
}

function elapsedMs(startedAt: number): number {
  return Math.max(0, performance.now() - startedAt);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
