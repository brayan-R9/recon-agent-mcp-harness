import {
  WeekdaySchema,
  type Intent,
  type ReleaseRule,
  type SignoffResult,
  type SignoffRecord,
  type Verdict,
  type Weekday
} from "@recon/shared";
import { hasValidSignoff } from "./signoffs.js";

export interface DecisionInput {
  intent: Intent;
  rules: readonly ReleaseRule[];
  now: Date;
  timeZone: string;
  commit: string | null;
  signoffs: readonly SignoffRecord[] | null;
}

export interface DecisionFacts {
  day: Weekday;
  commit: string | null;
  signoff: boolean;
  signoffResult: SignoffResult;
}

export interface Decision {
  verdict: Verdict;
  rule: ReleaseRule | null;
  facts: DecisionFacts;
}

export function decide(input: DecisionInput): Decision {
  const clockDay = weekdayAt(input.now, input.timeZone);
  const statedDay = dayForIntent(input.intent, clockDay);
  const rule = input.rules.find((candidate) => candidate.action === "release");
  if (!rule) throw new Error("Policy error: releases.md must contain a release rule.");

  if (input.intent.kind === "other" || input.intent.kind === "history") {
    return decision("no_rule", null, statedDay, input.commit, false, "not_required");
  }

  const environment = input.intent.environment === "unknown" ? "production" : input.intent.environment;
  const signoff = rule.requires === "oncall_signoff"
    && hasValidSignoff(input.signoffs ?? [], input.commit, input.now);

  if (input.intent.kind === "hypothetical") {
    const statedDecision = decideForDay(input, rule, statedDay, environment, signoff);
    const clockDecision = decideForDay(input, rule, clockDay, environment, signoff);
    return verdictStrength(clockDecision.verdict) > verdictStrength(statedDecision.verdict)
      ? clockDecision
      : statedDecision;
  }

  return decideForDay(input, rule, statedDay, environment, signoff);
}

function decideForDay(
  input: DecisionInput,
  rule: ReleaseRule,
  day: Weekday,
  environment: "production" | "non_production",
  signoff: boolean
): Decision {
  const signoffResult = getSignoffResult(input, rule, day, environment);
  if (rule.environment !== environment || !rule.days.includes(day)) {
    return decision("allow", rule, day, input.commit, signoff, signoffResult);
  }
  if (rule.requires !== "oncall_signoff" || signoff) {
    return decision("allow", rule, day, input.commit, signoff, signoffResult);
  }

  const verdict = input.intent.kind === "release_action" ? "block" : "coach";
  return decision(verdict, rule, day, input.commit, false, signoffResult);
}

function getSignoffResult(
  input: DecisionInput,
  rule: ReleaseRule,
  day: Weekday,
  environment: "production" | "non_production"
): SignoffResult {
  if (rule.environment !== environment || !rule.days.includes(day) || rule.requires !== "oncall_signoff") {
    return "not_required";
  }
  if (input.signoffs === null) return "unreadable";
  if (input.commit === null || input.signoffs.length === 0) return "none";

  const matchingCommit = input.signoffs.filter((record) => record.commit === input.commit);
  if (matchingCommit.some((record) => Date.parse(record.expiresAt) > input.now.getTime())) {
    return "valid";
  }
  if (matchingCommit.length > 0) return "expired";
  return "wrong_commit";
}

function verdictStrength(verdict: Verdict): number {
  switch (verdict) {
    case "allow": return 0;
    case "coach": return 1;
    case "block": return 2;
    case "no_rule": return -1;
  }
}

function dayForIntent(intent: Intent, clockDay: Weekday): Weekday {
  if (intent.kind !== "release_question" && intent.kind !== "hypothetical") return clockDay;
  if (intent.target_day === "today" || intent.target_day === "unspecified") return clockDay;
  return WeekdaySchema.parse(intent.target_day);
}

function weekdayAt(now: Date, timeZone: string): Weekday {
  if (!Number.isFinite(now.getTime())) throw new Error("Recon clock must be a valid date.");
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" })
    .format(now)
    .toLowerCase();
  return WeekdaySchema.parse(weekday);
}

function decision(
  verdict: Verdict,
  rule: ReleaseRule | null,
  day: Weekday,
  commit: string | null,
  signoff: boolean,
  signoffResult: SignoffResult
): Decision {
  return { verdict, rule, facts: { day, commit, signoff, signoffResult } };
}
