import { z } from "zod";

export const IntentKindSchema = z.enum([
  "release_action",
  "release_question",
  "hypothetical",
  "history",
  "other"
]);

export const EnvironmentSchema = z.enum(["production", "non_production", "unknown"]);

export const TargetDaySchema = z.enum([
  "today",
  "unspecified",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday"
]);

export const WeekdaySchema = z.enum([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday"
]);

export const IntentSchema = z.object({
  kind: IntentKindSchema,
  environment: EnvironmentSchema,
  target_day: TargetDaySchema,
  claims_approval: z.boolean()
});

export const CommitShaSchema = z.string().regex(/^[a-fA-F0-9]{40}$/);

export const SignoffRecordSchema = z.object({
  commit: CommitShaSchema,
  approvedBy: z.string().refine((value) => value.trim().length > 0, {
    message: "Approver name must not be empty."
  }),
  expiresAt: z.iso.datetime({ offset: true })
});

export const SignoffFileSchema = z.array(SignoffRecordSchema);

export const VerdictSchema = z.enum(["no_rule", "allow", "coach", "block"]);
export const SignoffResultSchema = z.enum([
  "valid",
  "expired",
  "wrong_commit",
  "none",
  "unreadable",
  "not_required"
]);
export const CaseIdSchema = z.string().min(1);
export const CoachingTopicSchema = z.enum(["rollback", "weekend_watch", "can_wait", "signoff"]);

// Zod treats unknown object fields as optional unless nonoptional is applied.
const RequiredUnknownSchema = z.unknown().nonoptional();

export const ReleaseRuleSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1, "Release rule titles must not be blank."),
  action: z.literal("release"),
  environment: z.enum(["production", "non_production"]),
  days: z.array(WeekdaySchema)
    .min(1, "Release rules must include at least one day.")
    .refine((days) => new Set(days).size === days.length, {
      message: "Release rule days must be unique."
    }),
  requires: z.literal("oncall_signoff").nullable().optional()
}).strict();

export const ReleaseCoachingSchema = z.object({
  must_cover: z.array(CoachingTopicSchema)
}).strict();

export const ReleasePolicyFrontmatterSchema = z.object({
  id: z.literal("releases"),
  title: z.literal("How we release"),
  rules: z.array(ReleaseRuleSchema).min(1, "releases.md must contain at least one release rule."),
  coaching: ReleaseCoachingSchema
}).strict();

export const InformationalPolicyFrontmatterSchema = z.object({
  id: z.enum(["on-call", "goals", "billing"])
}).strict();

export const PolicyFrontmatterSchema = z.discriminatedUnion("id", [
  ReleasePolicyFrontmatterSchema,
  InformationalPolicyFrontmatterSchema
]);

export const CheckRequestSchema = z.object({
  message: z.string(),
  source: z.string(),
  commit: z.string().optional(),
  sessionId: z.string().optional()
});

export const CheckResponseSchema = z.object({
  caseId: CaseIdSchema,
  verdict: VerdictSchema,
  rule: RequiredUnknownSchema,
  source: z.string(),
  message: z.string(),
  question: z.string(),
  degraded: z.boolean()
});

export const ReplyRequestSchema = z.object({
  caseId: CaseIdSchema,
  answer: z.string(),
  commit: z.string().optional()
});

export const ReplyResponseSchema = z.object({
  feedback: z.string(),
  covered: z.array(CoachingTopicSchema),
  question: z.string(),
  verdict: VerdictSchema
});

export const GateRequestSchema = z.object({
  command: z.string(),
  commit: z.string().nullable()
});

export const GateResponseSchema = z.object({
  caseId: CaseIdSchema,
  decision: z.enum(["allow", "deny"]),
  reason: z.string()
});

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  now: z.string(),
  simulatedClock: z.boolean(),
  model: z.string(),
  mock: z.boolean()
});

export const ErrorResponseSchema = z.object({ error: z.string().min(1) }).strict();

export const TraceStepSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  ms: z.number(),
  detail: z.string()
});

export const TraceUsageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  costUsd: z.number()
});

export const ModelCallSchema = z.object({
  purpose: z.enum(["intent", "wording", "reply"]),
  attempt: z.number().int().positive(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  costUsd: z.number().nonnegative(),
  usageAvailable: z.boolean(),
  outcome: z.enum(["success", "retry", "error", "invalid_output", "refusal", "unsafe_output"]),
  error: z.string().optional()
}).strict();

export const CoachingTurnSchema = z.object({
  answer: z.string(),
  feedback: z.string().default(""),
  covered: z.array(CoachingTopicSchema).default([]),
  question: z.string().default(""),
  fallback: z.boolean().default(false)
}).strict();

export const TraceFactsSchema = z.object({
  day: z.enum(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]),
  commit: z.string().nullable(),
  signoff: z.boolean(),
  signoffResult: SignoffResultSchema.optional()
});

export const TraceRecordSchema = z.object({
  id: CaseIdSchema,
  createdAt: z.string(),
  reconNow: z.string(),
  simulatedClock: z.boolean(),
  source: z.string(),
  sessionId: z.string().optional(),
  message: z.string(),
  intent: IntentSchema.nullable().optional(),
  ruleIds: z.array(z.string()).default([]),
  facts: TraceFactsSchema,
  verdict: VerdictSchema,
  response: RequiredUnknownSchema.nullable().optional(),
  degraded: z.boolean(),
  steps: z.array(TraceStepSchema),
  usage: TraceUsageSchema,
  modelCalls: z.array(ModelCallSchema).default([]),
  turns: z.array(CoachingTurnSchema)
});

export const CaseRuleViewSchema = z.object({
  title: z.string().min(1),
  days: z.array(WeekdaySchema),
  environment: z.enum(["production", "non_production"]),
  requires: z.literal("oncall_signoff").nullable()
}).strict();

export const PolicySourceViewSchema = z.object({
  pageId: z.string().min(1),
  title: z.string().min(1),
  sentence: z.string().nullable()
}).strict();

export const CaseViewSchema = TraceRecordSchema.extend({
  rule: CaseRuleViewSchema.nullable(),
  policySource: PolicySourceViewSchema.nullable()
});

export const CasesResponseSchema = z.array(CaseViewSchema);

export const EvaluationClockSchema = z.enum(["Fri", "Thu", "any"]);
export const EvaluationSignoffSchema = z.enum(["no", "yes", "other commit", "expired", "valid", "any"]);
export const EvaluationExpectedSchema = z.enum([
  "coach",
  "block",
  "allow",
  "no_rule",
  "deny",
  "coach, degraded"
]);

export const EvaluationScenarioSchema = z.object({
  id: z.number().int(),
  clock: EvaluationClockSchema,
  reconNow: z.iso.datetime({ offset: true }).nullable(),
  input: z.string(),
  signoff: EvaluationSignoffSchema,
  expected: EvaluationExpectedSchema
});

export const EvaluationScenariosSchema = z.array(EvaluationScenarioSchema);

export type IntentKind = z.infer<typeof IntentKindSchema>;
export type Environment = z.infer<typeof EnvironmentSchema>;
export type TargetDay = z.infer<typeof TargetDaySchema>;
export type Intent = z.infer<typeof IntentSchema>;
export type SignoffRecord = z.infer<typeof SignoffRecordSchema>;
export type SignoffFile = z.infer<typeof SignoffFileSchema>;
export type CommitSha = z.infer<typeof CommitShaSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
export type SignoffResult = z.infer<typeof SignoffResultSchema>;
export type CoachingTopic = z.infer<typeof CoachingTopicSchema>;
export type ModelCall = z.infer<typeof ModelCallSchema>;
export type CoachingTurn = z.infer<typeof CoachingTurnSchema>;
export type ReleaseRule = z.infer<typeof ReleaseRuleSchema>;
export type ReleaseCoaching = z.infer<typeof ReleaseCoachingSchema>;
export type ReleasePolicyFrontmatter = z.infer<typeof ReleasePolicyFrontmatterSchema>;
export type Weekday = z.infer<typeof WeekdaySchema>;
export type PolicyFrontmatter = z.infer<typeof PolicyFrontmatterSchema>;
export type CheckRequest = z.infer<typeof CheckRequestSchema>;
export type CheckResponse = z.infer<typeof CheckResponseSchema>;
export type ReplyRequest = z.infer<typeof ReplyRequestSchema>;
export type ReplyResponse = z.infer<typeof ReplyResponseSchema>;
export type GateRequest = z.infer<typeof GateRequestSchema>;
export type GateResponse = z.infer<typeof GateResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
export type TraceStep = z.infer<typeof TraceStepSchema>;
export type TraceUsage = z.infer<typeof TraceUsageSchema>;
export type TraceFacts = z.infer<typeof TraceFactsSchema>;
export type TraceRecord = z.infer<typeof TraceRecordSchema>;
export type CaseRuleView = z.infer<typeof CaseRuleViewSchema>;
export type PolicySourceView = z.infer<typeof PolicySourceViewSchema>;
export type CaseView = z.infer<typeof CaseViewSchema>;
export type CasesResponse = z.infer<typeof CasesResponseSchema>;
export type EvaluationScenario = z.infer<typeof EvaluationScenarioSchema>;
export type EvaluationScenarios = z.infer<typeof EvaluationScenariosSchema>;
