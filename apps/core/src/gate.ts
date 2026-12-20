import { randomUUID } from "node:crypto";
import { bodyLimit } from "hono/body-limit";
import type { Context, Hono } from "hono";
import {
  GateRequestSchema,
  GateResponseSchema,
  ErrorResponseSchema,
  IntentSchema,
  WeekdaySchema,
  type GateResponse,
  type SignoffResult,
  type TraceRecord
} from "@recon/shared";
import { decide } from "./decide.js";
import { MAX_REQUEST_BODY_BYTES } from "./api-constants.js";
import { appendTrace } from "./trace.js";
import type { ReconClock } from "./clock.js";
import type { LoadedPolicies } from "./policies.js";
import type { SignoffRecord } from "@recon/shared";

export interface GateRouteDependencies {
  clock: ReconClock;
  reconHome: string;
  loadPolicies: () => LoadedPolicies;
  readSignoffs: () => Promise<SignoffRecord[]>;
}

export function registerGateRoute(app: Hono, dependencies: GateRouteDependencies): void {
  app.post("/gate", async (context) => {
      let rawBody: unknown;
      try {
        rawBody = await context.req.json() as unknown;
      } catch {
        return denyGate(context, dependencies, "Gate request body is not valid JSON.", "invalid_json");
      }

      const parsed = GateRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return denyGate(context, dependencies, "Gate request body is invalid.", "invalid_body");
      }
      if (parsed.data.commit === null) {
        return denyGate(context, dependencies, "A commit SHA is required for a gate decision.", "missing_commit", {
          command: parsed.data.command,
          commit: null
        });
      }

      let now: Date;
      try {
        now = dependencies.clock.now();
      } catch (error) {
        return denyGate(context, dependencies, "Recon could not read its clock; the command is denied.", "clock_error", {
          command: parsed.data.command,
          commit: parsed.data.commit,
          detail: errorMessage(error)
        });
      }

      let policies: LoadedPolicies;
      try {
        policies = dependencies.loadPolicies();
      } catch (error) {
        return writeGateResult(context, dependencies, {
          command: parsed.data.command,
          commit: parsed.data.commit,
          now,
          decision: "deny",
          reason: "Recon could not load its release policy; the command is denied.",
          detail: errorMessage(error),
          degraded: true
        });
      }

      let signoffs: SignoffRecord[];
      try {
        signoffs = await dependencies.readSignoffs();
      } catch (error) {
        const unavailable = decide({
          intent: IntentSchema.parse({
            kind: "release_action",
            environment: "production",
            target_day: "today",
            claims_approval: false
          }),
          rules: policies.rules,
          now,
          timeZone: dependencies.clock.timeZone,
          commit: parsed.data.commit,
          signoffs: null
        });
        return writeGateResult(context, dependencies, {
          command: parsed.data.command,
          commit: parsed.data.commit,
          now,
          policies,
          day: unavailable.facts.day,
          signoff: unavailable.facts.signoff,
          signoffResult: unavailable.facts.signoffResult,
          decision: "deny",
          reason: "Recon could not read sign-off records; the command is denied.",
          detail: errorMessage(error),
          degraded: true
        });
      }

      try {
        const result = decide({
          intent: IntentSchema.parse({
            kind: "release_action",
            environment: "production",
            target_day: "today",
            claims_approval: false
          }),
          rules: policies.rules,
          now,
          timeZone: dependencies.clock.timeZone,
          commit: parsed.data.commit,
          signoffs
        });
        const allowed = result.verdict === "allow";
        return writeGateResult(context, dependencies, {
          command: parsed.data.command,
          commit: parsed.data.commit,
          now,
          policies,
          day: result.facts.day,
          signoff: result.facts.signoff,
          signoffResult: result.facts.signoffResult,
          decision: allowed ? "allow" : "deny",
          reason: allowed
            ? "The release policy allows this command."
            : "No valid on-call sign-off is recorded for this commit.",
          detail: allowed ? "Policy decision: allow." : "Policy decision: block.",
          degraded: false
        });
      } catch (error) {
        return writeGateResult(context, dependencies, {
          command: parsed.data.command,
          commit: parsed.data.commit,
          now,
          policies,
          decision: "deny",
          reason: "Recon could not decide this command safely; the command is denied.",
          detail: errorMessage(error),
          degraded: true
        });
      }
    });
}

export function requestBodyLimit(dependencies: GateRouteDependencies) {
  return bodyLimit({
    maxSize: MAX_REQUEST_BODY_BYTES,
    onError: (context) => {
      if (context.req.method === "POST" && context.req.path.replace(/\/+$/, "") === "/gate") {
        return denyGate(context, dependencies, "Gate request body exceeds 64 KiB.", "body_limit");
      }
      return context.json(ErrorResponseSchema.parse({ error: "Request body exceeds 64 KiB." }), 413);
    }
  });
}

interface GateResultInput {
  command: string;
  commit: string | null;
  now: Date;
  policies?: LoadedPolicies;
  day?: TraceRecord["facts"]["day"];
  signoff?: boolean;
  signoffResult?: SignoffResult;
  decision: GateResponse["decision"];
  reason: string;
  detail: string;
  degraded: boolean;
}

async function denyGate(
  context: Context,
  dependencies: GateRouteDependencies,
  reason: string,
  stepName: string,
  input: Partial<Pick<GateResultInput, "command" | "commit" | "detail">> = {}
): Promise<Response> {
  let now: Date;
  now = dependencies.clock.now();
  return writeGateResult(context, dependencies, {
    command: input.command ?? "[invalid gate request]",
    commit: input.commit ?? null,
    now,
    decision: "deny",
    reason,
    detail: input.detail ?? reason,
    degraded: stepName !== "missing_commit"
  }, stepName);
}

async function writeGateResult(
  context: Context,
  dependencies: GateRouteDependencies,
  input: GateResultInput,
  stepName = "gate"
): Promise<Response> {
  const caseId = randomUUID();
  const day = input.day ?? weekdayAt(input.now, dependencies.clock.timeZone);
  const ruleIds = input.policies?.rules.map((rule) => rule.id) ?? [];
  const trace = {
    id: caseId,
    createdAt: input.now.toISOString(),
    reconNow: input.now.toISOString(),
    simulatedClock: dependencies.clock.simulated,
    source: "gate",
    message: input.command,
    intent: {
      kind: "release_action",
      environment: "production",
      target_day: "today",
      claims_approval: false
    },
    ruleIds,
    facts: {
      day,
      commit: input.commit,
      signoff: input.signoff ?? false,
      ...(input.signoffResult === undefined ? {} : { signoffResult: input.signoffResult })
    },
    verdict: input.decision === "allow" ? "allow" : "block",
    response: { decision: input.decision, reason: input.reason },
    degraded: input.degraded,
    steps: [{ name: stepName, ok: !input.degraded, ms: 0, detail: input.detail }],
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    modelCalls: [],
    turns: []
  } satisfies TraceRecord;

  let result = GateResponseSchema.parse({ caseId, decision: input.decision, reason: input.reason });
  try {
    await appendTrace(trace, dependencies.reconHome);
  } catch {
    result = GateResponseSchema.parse({
      caseId,
      decision: "deny",
      reason: "Recon could not persist the gate trace; the command is denied."
    });
  }
  return context.json(result, 200);
}

function weekdayAt(now: Date, timeZone: string): TraceRecord["facts"]["day"] {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" })
    .format(now)
    .toLowerCase();
  return WeekdaySchema.parse(weekday);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
