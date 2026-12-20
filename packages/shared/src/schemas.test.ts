import { describe, expect, it } from "vitest";
import {
  CasesResponseSchema,
  CaseIdSchema,
  CheckRequestSchema,
  CheckResponseSchema,
  CommitShaSchema,
  ErrorResponseSchema,
  GateRequestSchema,
  GateResponseSchema,
  HealthResponseSchema,
  IntentSchema,
  PolicyFrontmatterSchema,
  ReplyRequestSchema,
  ReplyResponseSchema,
  SignoffFileSchema,
  SignoffRecordSchema,
  TraceRecordSchema
} from "./schemas.js";

describe("shared contracts", () => {
  it("accepts the intent fields and enum values specified in the plan", () => {
    expect(IntentSchema.parse({
      kind: "release_question",
      environment: "production",
      target_day: "friday",
      claims_approval: false
    })).toEqual({
      kind: "release_question",
      environment: "production",
      target_day: "friday",
      claims_approval: false
    });

    expect(IntentSchema.safeParse({
      kind: "deployment",
      environment: "production",
      target_day: "friday",
      claims_approval: false
    }).success).toBe(false);
  });

  it("validates the ISO sign-off expiry field", () => {
    const record = {
      commit: "a".repeat(40),
      approvedBy: "priya",
      expiresAt: "2026-12-11T16:00:00+05:30"
    };

    expect(SignoffRecordSchema.safeParse(record).success).toBe(true);
    expect(SignoffFileSchema.safeParse([record]).success).toBe(true);
    expect(CommitShaSchema.safeParse("A".repeat(40)).success).toBe(true);
    expect(CommitShaSchema.safeParse("a".repeat(39)).success).toBe(false);
    expect(CommitShaSchema.safeParse("a".repeat(41)).success).toBe(false);
    expect(CommitShaSchema.safeParse("g".repeat(40)).success).toBe(false);
    expect(SignoffRecordSchema.safeParse({ ...record, commit: "a".repeat(39) }).success).toBe(false);

    expect(SignoffRecordSchema.safeParse({
      commit: "a".repeat(40),
      approvedBy: "priya",
      expiresAt: "not a time"
    }).success).toBe(false);
  });

  it("accepts the release policy frontmatter and rejects machine rules on informational pages", () => {
    expect(PolicyFrontmatterSchema.safeParse({
      id: "releases",
      title: "How we release",
      rules: [{
        id: "friday-signoff",
        title: "Friday production releases need on-call sign-off",
        action: "release",
        environment: "production",
        days: ["friday"],
        requires: "oncall_signoff"
      }],
      coaching: { must_cover: ["rollback", "weekend_watch", "can_wait", "signoff"] }
    }).success).toBe(true);

    expect(PolicyFrontmatterSchema.safeParse({
      id: "goals",
      rules: []
    }).success).toBe(false);
  });

  it("validates the check request and response fields", () => {
    expect(CaseIdSchema.safeParse("case-1").success).toBe(true);
    expect(CaseIdSchema.safeParse("").success).toBe(false);
    expect(CheckRequestSchema.safeParse({
      message: "How do I release?",
      source: "hook"
    }).success).toBe(true);

    expect(CheckResponseSchema.safeParse({
      caseId: "case-1",
      verdict: "coach",
      rule: null,
      source: "hook",
      message: "How do I release?",
      question: "Can it wait until Monday?",
      degraded: false
    }).success).toBe(true);

    expect(CheckResponseSchema.safeParse({
      caseId: "case-1",
      verdict: "coach",
      source: "hook",
      message: "How do I release?",
      question: "Can it wait until Monday?",
      degraded: false
    }).success).toBe(false);
  });

  it("validates the reply and gate request and response fields", () => {
    expect(ReplyRequestSchema.safeParse({ caseId: "case-1", answer: "We can wait." }).success).toBe(true);
    expect(ReplyResponseSchema.safeParse({
      feedback: "That covers waiting.",
      covered: ["can_wait"],
      question: "Who will watch the rollback?",
      verdict: "coach"
    }).success).toBe(true);
    expect(ReplyResponseSchema.safeParse({
      feedback: "That covers waiting.",
      covered: ["team_approved"],
      question: "Who will watch the rollback?",
      verdict: "coach"
    }).success).toBe(false);

    expect(GateRequestSchema.safeParse({
      command: "git push origin main",
      commit: null
    }).success).toBe(true);

    expect(GateRequestSchema.safeParse({ command: "git push origin main" }).success).toBe(false);
    expect(GateResponseSchema.safeParse({
      caseId: "case-2",
      decision: "deny",
      reason: "No valid sign-off was recorded."
    }).success).toBe(true);
  });

  it("validates health and trace records", () => {
    expect(ErrorResponseSchema.safeParse({ error: "Invalid request." }).success).toBe(true);
    expect(ErrorResponseSchema.safeParse({ message: "Invalid request." }).success).toBe(false);
    expect(HealthResponseSchema.safeParse({
      ok: true,
      now: "2026-12-11T16:00:00+05:30",
      simulatedClock: true,
      model: "gpt-6-luna",
      mock: true
    }).success).toBe(true);

    const record = {
      id: "case-1",
      createdAt: "2026-12-11T10:30:00.000Z",
      reconNow: "2026-12-11T16:00:00+05:30",
      simulatedClock: true,
      source: "hook",
      message: "How do I release?",
      intent: {
        kind: "release_question",
        environment: "production",
        target_day: "unspecified",
        claims_approval: false
      },
      ruleIds: ["friday-signoff"],
      facts: { day: "friday", commit: null, signoff: false, signoffResult: "none" },
      verdict: "coach",
      response: { explanation: "Friday releases need on-call sign-off." },
      degraded: false,
      steps: [{ name: "intent", ok: true, ms: 5, detail: "mock" }],
      usage: { inputTokens: 12, outputTokens: 8, costUsd: 0 },
      modelCalls: [],
      turns: []
    };

    expect(TraceRecordSchema.safeParse(record).success).toBe(true);
    expect(CasesResponseSchema.safeParse([{
      ...record,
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
    }]).success).toBe(true);
    const { response: _response, ...recordWithoutResponse } = record;
    const { intent: _intent, ...recordWithoutIntent } = recordWithoutResponse;
    expect(TraceRecordSchema.safeParse(recordWithoutIntent).success).toBe(true);
  });
});
