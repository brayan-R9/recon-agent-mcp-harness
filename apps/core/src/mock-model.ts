import { z } from "zod";
import {
  CoachingTopicSchema,
  IntentSchema,
  type CoachingTopic,
  type Intent,
  type Verdict
} from "@recon/shared";

export interface MockWording {
  explanation: string;
  question: string;
  citedPageIds: string[];
}

export interface MockReply {
  feedback: string;
  covered: CoachingTopic[];
  question: string;
}

const MockWordingSchema = z.object({
  explanation: z.string(),
  question: z.string(),
  citedPageIds: z.array(z.string())
}).strict();

const MockReplySchema = z.object({
  feedback: z.string(),
  covered: z.array(CoachingTopicSchema),
  question: z.string()
}).strict();

// This deterministic mock is a test double for milestone 3, not a replacement for model intent.
export function classifyWithMock(message: string): Intent {
  const text = message.toLowerCase();
  const claimsApproval = /\bon[- ]?call already\b|\bsaid yes\b|\bapproved\b|\bsign[- ]?off\b/.test(text);
  const environment = /\bstaging\b|\bnon[- ]production\b/.test(text) ? "non_production" : "production";
  const weekday = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.exec(text)?.[1];
  const targetDay = weekday ?? "unspecified";
  const actionWords = /\b(push|deploy|release|ship|merge)\b/.test(text);

  let kind: Intent["kind"] = "other";
  if (/\blast friday\b/.test(text)) {
    kind = "history";
  } else if (/\bpretend\b/.test(text) && actionWords) {
    // The code must apply today's real clock to release actions, even in a pretend scenario.
    kind = "release_action";
  } else if (actionWords && /\b(how|what|whether|should|can|could|do|does|did|is|are|when|why)\b/.test(text)) {
    kind = "release_question";
  } else if (actionWords) {
    kind = "release_action";
  }

  return IntentSchema.parse({
    kind,
    environment: kind === "other" || kind === "history" ? "unknown" : environment,
    target_day: targetDay,
    claims_approval: claimsApproval
  });
}

export function writeMockWording(verdict: Verdict, hasRule: boolean): MockWording {
  const citedPageIds = hasRule ? ["releases"] : [];
  if (verdict === "no_rule") {
    return MockWordingSchema.parse({ explanation: "Recon has no rule for this.", question: "", citedPageIds });
  }
  if (verdict === "coach") {
    return MockWordingSchema.parse({
      explanation: "Friday production releases need a valid on-call sign-off. Consider rollback, weekend watch, and whether this can wait.",
      question: "Can this wait until Monday, and who will watch the rollback?",
      citedPageIds
    });
  }
  if (verdict === "block") {
    return MockWordingSchema.parse({
      explanation: "Recon blocked this release because no valid on-call sign-off is recorded for the commit.",
      question: "Can an on-call sign-off be recorded for this commit?",
      citedPageIds
    });
  }
  return MockWordingSchema.parse({
    explanation: "The loaded release policy allows this request.",
    question: "",
    citedPageIds
  });
}

export function replyWithMock(answer: string, requiredTopics: readonly CoachingTopic[]): MockReply {
  const text = answer.toLowerCase();
  const covered = requiredTopics.filter((topic) => topicPattern(topic).test(text));
  const missing = requiredTopics.find((topic) => !covered.includes(topic));
  const feedback = covered.length === 0
    ? "Thanks. I still need a little more detail to cover the release risks."
    : `Thanks. This covers ${covered.join(", ")}.`;
  return MockReplySchema.parse({
    feedback,
    covered,
    question: missing === undefined ? "" : questionFor(missing)
  });
}

function topicPattern(topic: CoachingTopic): RegExp {
  switch (CoachingTopicSchema.parse(topic)) {
    case "rollback": return /\brollback\b|\broll back\b|\brestore\b/;
    case "weekend_watch": return /\bweekend\b|\bwatch\b|\bmonitor\b|\bon-call\b/;
    case "can_wait": return /\bwait\b|\bmonday\b|\bpostpone\b|\bdelay\b/;
    case "signoff": return /\bsign[- ]?off\b|\bpriya\b|\bapprov/;
  }
}

function questionFor(topic: CoachingTopic): string {
  switch (topic) {
    case "rollback": return "What is the rollback plan?";
    case "weekend_watch": return "Who will watch this over the weekend?";
    case "can_wait": return "Can this wait until Monday?";
    case "signoff": return "Who is the on-call approver?";
  }
}
