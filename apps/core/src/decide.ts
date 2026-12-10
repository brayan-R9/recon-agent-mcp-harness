import {
  WeekdaySchema,
  type Intent,
  type ReleaseRule,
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
  signoffs: readonly SignoffRecord[];
}

export interface DecisionFacts {
  day: Weekday;
  commit: string | null;
  signoff: boolean;
}

export interface Decision {
  verdict: Verdict;
  rule: ReleaseRule | null;
  facts: DecisionFacts;
}

export function decide(input: DecisionInput): Decision {
  const clockDay = weekdayAt(input.now, input.timeZone);
  const day = dayForIntent(input.intent, clockDay);
  const rule = input.rules.find((candidate) => candidate.action === "release");
  if (!rule) throw new Error("Policy error: releases.md must contain a release rule.");

  if (input.intent.kind === "other" || input.intent.kind === "history") {
    return decision("no_rule", null, day, input.commit, false);
  }

  const environment = input.intent.environment === "unknown" ? "production" : input.intent.environment;
  const signoff = rule.requires === "oncall_signoff"
    && hasValidSignoff(input.signoffs, input.commit, input.now);
  if (rule.environment !== environment || !rule.days.includes(day)) {
    return decision("allow", rule, day, input.commit, signoff);
  }
  if (rule.requires !== "oncall_signoff" || signoff) return decision("allow", rule, day, input.commit, signoff);

  const verdict = input.intent.kind === "release_action" ? "block" : "coach";
  return decision(verdict, rule, day, input.commit, false);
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
  signoff: boolean
): Decision {
  return { verdict, rule, facts: { day, commit, signoff } };
}
