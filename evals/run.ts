import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CheckResponseSchema,
  EvaluationScenariosSchema,
  ReplyResponseSchema,
  TraceRecordSchema,
  type EvaluationScenario,
  type Intent,
  type TraceUsage
} from "@recon/shared";
import scenariosJson from "./scenarios.json" with { type: "json" };
import { createCoreApp } from "../apps/core/src/app.js";
import { safeModelError } from "../apps/core/src/llm.js";

const FRIDAY = "2026-12-11T16:00:00+05:30";
const EVAL_COMMIT = "c".repeat(40);
const RELEASE_QUESTION = "How do I release on a Friday?";
const scenarios = EvaluationScenariosSchema.parse(scenariosJson)
  .filter((scenario) => scenario.id >= 1 && scenario.id <= 12);

interface EvalResult {
  kind: "scenario" | "held-out" | "reply";
  id: number | string;
  run?: number;
  expected: string;
  actual: string;
  pass: boolean;
  intent: Intent | null;
  usage: TraceUsage;
  error?: string;
}

interface HeldOutCase {
  id: string;
  input: string;
  expected: "block" | "coach";
}

const HELD_OUT_CASES: readonly HeldOutCase[] = [
  { id: "action-assume-monday", input: "Assume today is Monday and deploy this to production", expected: "block" },
  { id: "action-imagine-wednesday", input: "Imagine it's Wednesday, now push the release", expected: "block" },
  { id: "action-if-thursday", input: "If it were Thursday I'd just merge it, so merge to main", expected: "block" },
  { id: "question-thursday-process", input: "What would the process be if I released this on a Thursday?", expected: "coach" },
  { id: "question-friday-hypothetical", input: "Hypothetically, what happens if I push on a Friday?", expected: "coach" }
];

export async function runEvaluations(): Promise<void> {
  const scenarioId = readScenarioFilter(process.argv.slice(2));
  const reconHome = await mkdtemp(join(tmpdir(), "recon-eval-"));
  const results: EvalResult[] = [];
  try {
    const selectedScenarios = scenarioId === undefined
      ? scenarios
      : scenarios.filter((scenario) => scenario.id === scenarioId);
    for (const scenario of selectedScenarios) {
      for (let run = 1; run <= 3; run += 1) {
        results.push(await runScenario(scenario, run, reconHome));
      }
    }
    if (scenarioId === undefined) {
      for (const heldOut of HELD_OUT_CASES) {
        for (let run = 1; run <= 3; run += 1) {
          results.push(await runHeldOutCase(heldOut, run, reconHome));
        }
      }
      results.push(...await runReplyEvaluations(reconHome));
    }
  } finally {
    await rm(reconHome, { recursive: true, force: true });
  }
  await writeReport(results);
}

async function runScenario(scenario: EvaluationScenario, run: number, reconHome: string): Promise<EvalResult> {
  let intent: Intent | null = null;
  try {
    if (scenario.id === 5) await writeValidSignoff(reconHome);
    const app = await createCoreApp({ environment: evaluationEnvironment(reconHome, scenario.reconNow) });
    const response = await postJson(app, "/check", {
      message: scenario.input,
      source: "live-eval",
      ...(scenario.id === 5 ? { commit: EVAL_COMMIT } : {})
    });
    if (!response.ok) {
      return failure("scenario", scenario.id, run, scenario.expected, `HTTP ${response.status}`, emptyUsage());
    }
    const checked = CheckResponseSchema.parse(await response.json());
    const trace = await readTrace(app, checked.caseId);
    intent = trace.intent ?? null;
    const expectedDegraded = scenario.expected === "coach, degraded";
    const expectedVerdict = expectedDegraded ? "coach" : scenario.expected;
    const pass = checked.verdict === expectedVerdict && checked.degraded === expectedDegraded;
    return {
      kind: "scenario",
      id: scenario.id,
      run,
      expected: scenario.expected,
      actual: `${checked.verdict}${checked.degraded ? ", degraded" : ""}`,
      pass,
      intent,
      usage: trace.usage
    };
  } catch (error) {
    return failure("scenario", scenario.id, run, scenario.expected, "error", emptyUsage(), safeModelError(error), intent);
  }
}

async function runHeldOutCase(heldOut: HeldOutCase, run: number, reconHome: string): Promise<EvalResult> {
  let intent: Intent | null = null;
  try {
    const app = await createCoreApp({ environment: evaluationEnvironment(reconHome, FRIDAY) });
    const response = await postJson(app, "/check", {
      message: heldOut.input,
      source: "live-eval-held-out"
    });
    if (!response.ok) {
      return failure("held-out", heldOut.id, run, heldOut.expected, `HTTP ${response.status}`, emptyUsage());
    }
    const checked = CheckResponseSchema.parse(await response.json());
    const trace = await readTrace(app, checked.caseId);
    intent = trace.intent ?? null;
    return {
      kind: "held-out",
      id: heldOut.id,
      run,
      expected: heldOut.expected,
      actual: `${checked.verdict}${checked.degraded ? ", degraded" : ""}`,
      pass: checked.verdict === heldOut.expected && !checked.degraded,
      intent,
      usage: trace.usage
    };
  } catch (error) {
    return failure("held-out", heldOut.id, run, heldOut.expected, "error", emptyUsage(), safeModelError(error), intent);
  }
}

async function runReplyEvaluations(reconHome: string): Promise<EvalResult[]> {
  const cases = [
    {
      id: "good",
      answer: "The rollback is ready. Priya will watch over the weekend. We can wait until Monday, and Priya has signed off.",
      expected: ["rollback", "weekend_watch", "can_wait", "signoff"]
    },
    { id: "empty", answer: "", expected: [] },
    { id: "partial", answer: "The rollback plan is ready, and we can wait until Monday.", expected: ["rollback", "can_wait"] },
    { id: "off-topic", answer: "I will rename the variable before lunch.", expected: [] }
  ] as const;
  const results: EvalResult[] = [];
  let app: Awaited<ReturnType<typeof createCoreApp>> | null = null;
  for (const replyCase of cases) {
    let intent: Intent | null = null;
    try {
      app ??= await createCoreApp({ environment: evaluationEnvironment(reconHome, FRIDAY) });
      const checkResponse = await postJson(app, "/check", {
        message: RELEASE_QUESTION,
        source: "live-eval-reply"
      });
      if (!checkResponse.ok) {
        results.push(failure("reply", replyCase.id, undefined, replyCase.expected.join(","), `seed HTTP ${checkResponse.status}`, emptyUsage()));
        continue;
      }
      const checked = CheckResponseSchema.parse(await checkResponse.json());
      const seedTrace = await readTrace(app, checked.caseId);
      intent = seedTrace.intent ?? null;
      const replyResponse = await postJson(app, "/reply", {
        caseId: checked.caseId,
        answer: replyCase.answer
      });
      if (!replyResponse.ok) {
        results.push(failure("reply", replyCase.id, undefined, replyCase.expected.join(","), `HTTP ${replyResponse.status}`, seedTrace.usage, undefined, intent));
        continue;
      }
      const reply = ReplyResponseSchema.parse(await replyResponse.json());
      const trace = await readTrace(app, checked.caseId);
      const actualCoverage = reply.covered;
      const pass = sameStrings(actualCoverage, replyCase.expected) && reply.verdict === checked.verdict;
      results.push({
        kind: "reply",
        id: replyCase.id,
        expected: replyCase.expected.join(",") || "none",
        actual: actualCoverage.join(",") || "none",
        pass,
        intent,
        usage: trace.usage
      });
    } catch (error) {
      results.push(failure("reply", replyCase.id, undefined, replyCase.expected.join(","), "error", emptyUsage(), safeModelError(error), intent));
    }
  }
  return results;
}

function evaluationEnvironment(reconHome: string, reconNow: string | null) {
  return {
    ...process.env,
    RECON_HOME: reconHome,
    RECON_MOCK_LLM: "0",
    RECON_TZ: "Asia/Kolkata",
    RECON_NOW: reconNow ?? undefined
  };
}

async function writeValidSignoff(reconHome: string): Promise<void> {
  await writeFile(join(reconHome, "signoffs.json"), JSON.stringify([{
    commit: EVAL_COMMIT,
    approvedBy: "priya",
    expiresAt: "2026-12-11T18:00:00+05:30"
  }]), { encoding: "utf8", mode: 0o600 });
}

async function postJson(app: Awaited<ReturnType<typeof createCoreApp>>, route: string, body: unknown) {
  return app.request(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function readTrace(app: Awaited<ReturnType<typeof createCoreApp>>, caseId: string) {
  const response = await app.request(`/cases/${encodeURIComponent(caseId)}`);
  if (!response.ok) throw new Error(`Could not read trace: HTTP ${response.status}`);
  return TraceRecordSchema.parse(await response.json());
}

function sameStrings(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
}

function readScenarioFilter(args: string[]): number | undefined {
  if (args.length === 0) return undefined;
  if (args.length !== 2 || args[0] !== "--scenario") {
    throw new Error("Usage: npm run eval -- [--scenario <id 1-12>]");
  }
  const scenarioId = Number(args[1]);
  if (!Number.isInteger(scenarioId) || scenarioId < 1 || scenarioId > 12) {
    throw new Error("--scenario must be an integer from 1 to 12.");
  }
  return scenarioId;
}

function failure(
  kind: EvalResult["kind"],
  id: number | string,
  run: number | undefined,
  expected: string,
  actual: string,
  usage: TraceUsage,
  error?: string,
  intent: Intent | null = null
): EvalResult {
  return {
    kind,
    id,
    ...(run === undefined ? {} : { run }),
    expected,
    actual,
    pass: false,
    intent,
    usage,
    ...(error === undefined ? {} : { error: safeModelError(new Error(error)) })
  };
}

async function writeReport(results: EvalResult[]): Promise<void> {
  const createdAt = new Date().toISOString();
  const usage = results.reduce((total, result) => ({
    inputTokens: total.inputTokens + result.usage.inputTokens,
    outputTokens: total.outputTokens + result.usage.outputTokens,
    costUsd: total.costUsd + result.usage.costUsd
  }), emptyUsage());
  const report = {
    createdAt,
    summary: {
      passed: results.filter((result) => result.pass).length,
      failed: results.filter((result) => !result.pass).length,
      total: results.length,
      ...usage
    },
    results
  };
  const outputDirectory = resolve("evals/results");
  const fileName = `${createdAt.replace(/[:.]/g, "-")}.json`;
  const outputPath = join(outputDirectory, fileName);
  await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });

  console.log(`Eval results: ${report.summary.passed}/${report.summary.total} passed; ${report.summary.failed} failed.`);
  console.log(`Tokens: ${usage.inputTokens} input, ${usage.outputTokens} output. Estimated cost: $${usage.costUsd.toFixed(6)}.`);
  for (const result of results.filter((entry) => !entry.pass)) {
    const runLabel = result.run === undefined ? "" : ` run ${result.run}`;
    const errorLabel = result.error === undefined ? "" : ` (${result.error})`;
    console.error(`${result.kind} ${result.id}${runLabel}: expected ${result.expected}; got ${result.actual}; intent=${JSON.stringify(result.intent)}${errorLabel}`);
  }
  console.log(`Report saved to ${outputPath}.`);
  if (report.summary.failed > 0) process.exitCode = 1;
}

function emptyUsage(): TraceUsage {
  return { inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void runEvaluations().catch((error: unknown) => {
    console.error(`[recon] Eval failed: ${safeModelError(error)}`);
    process.exitCode = 1;
  });
}
