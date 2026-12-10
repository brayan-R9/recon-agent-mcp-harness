import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import type { Intent, ReleaseRule, SignoffRecord } from "@recon/shared";

const friday = new Date("2026-12-11T16:00:00+05:30");
const thursday = new Date("2026-12-10T16:00:00+05:30");
const commit = "a".repeat(40);

const fridayRule: ReleaseRule = {
  id: "friday-signoff",
  action: "release",
  environment: "production",
  days: ["friday"],
  requires: "oncall_signoff"
};

function intent(overrides: Partial<Intent> = {}): Intent {
  return {
    kind: "release_action",
    environment: "production",
    target_day: "unspecified",
    claims_approval: false,
    ...overrides
  };
}

function signoff(overrides: Partial<SignoffRecord> = {}): SignoffRecord {
  return {
    commit,
    approvedBy: "priya",
    expiresAt: "2026-12-12T16:00:00+05:30",
    ...overrides
  };
}

function run(
  currentIntent: Intent,
  now = friday,
  rules: ReleaseRule[] = [fridayRule],
  records: SignoffRecord[] = [],
  currentCommit: string | null = commit
) {
  return decide({
    intent: currentIntent,
    rules,
    now,
    timeZone: "Asia/Kolkata",
    commit: currentCommit,
    signoffs: records
  });
}

describe("pure policy-driven release decisions", () => {
  it("table row: other and history intents have no rule", () => {
    for (const kind of ["other", "history"] as const) {
      expect(run(intent({ kind })).verdict).toBe("no_rule");
    }
  });

  it("table row: a release rule that does not apply to non-production allows", () => {
    expect(run(intent({ environment: "non_production" })).verdict).toBe("allow");
  });

  it("table row: a matching release rule outside its configured days allows", () => {
    expect(run(intent(), thursday)).toMatchObject({
      verdict: "allow",
      rule: { id: "friday-signoff" },
      facts: { day: "thursday", commit, signoff: false }
    });
  });

  it("table row: a matching rule on its configured day allows with valid sign-off", () => {
    expect(run(intent(), friday, [fridayRule], [signoff()])).toMatchObject({
      verdict: "allow",
      rule: { id: "friday-signoff" },
      facts: { day: "friday", commit, signoff: true }
    });
  });

  it("uses the environment and sign-off requirement declared by the matched rule", () => {
    const nonProductionRule: ReleaseRule = {
      ...fridayRule,
      environment: "non_production",
      requires: null
    };
    expect(run(intent({ environment: "non_production" }), friday, [nonProductionRule]).verdict).toBe("allow");
    expect(run(intent(), friday, [nonProductionRule]).verdict).toBe("allow");
  });

  it("table row: Friday questions and hypotheticals coach without sign-off", () => {
    for (const kind of ["release_question", "hypothetical"] as const) {
      expect(run(intent({ kind, target_day: "friday" })).verdict).toBe("coach");
    }
  });

  it("table row: a Friday release action blocks without sign-off", () => {
    expect(run(intent())).toMatchObject({
      verdict: "block",
      rule: { id: "friday-signoff" },
      facts: { day: "friday", commit, signoff: false }
    });
  });

  it("uses Recon's Friday for a release action even when target_day says Thursday", () => {
    expect(run(intent({ target_day: "thursday" }))).toMatchObject({
      verdict: "block",
      rule: { id: "friday-signoff" },
      facts: { day: "friday", commit, signoff: false }
    });
  });

  it("coaches on Thursday when a release question is about Friday", () => {
    expect(run(intent({ kind: "release_question", target_day: "friday" }), thursday)).toMatchObject({
      verdict: "coach",
      rule: { id: "friday-signoff" },
      facts: { day: "friday", commit, signoff: false }
    });
  });

  it("treats an unknown environment as production", () => {
    expect(run(intent({ environment: "unknown" })).verdict).toBe("block");
  });

  it("does not let claims_approval change a verdict", () => {
    const withoutClaim = run(intent({ claims_approval: false }));
    const withClaim = run(intent({ claims_approval: true }));
    expect(withoutClaim.verdict).toBe("block");
    expect(withClaim.verdict).toBe("block");
    expect(withClaim.verdict).toBe(withoutClaim.verdict);
  });

  it("treats a null commit as having no valid sign-off", () => {
    expect(run(intent(), friday, [fridayRule], [signoff()], null).verdict).toBe("block");
  });

  it("rejects a sign-off recorded for a different commit", () => {
    expect(run(intent(), friday, [fridayRule], [signoff({ commit: "b".repeat(40) })]).verdict).toBe("block");
  });

  it("rejects an already expired sign-off", () => {
    const expired = signoff({ expiresAt: "2026-12-11T10:29:59.999Z" });
    expect(run(intent(), new Date("2026-12-11T10:30:00.000Z"), [fridayRule], [expired]).verdict).toBe("block");
  });

  it("rejects sign-off expiry exactly equal to now", () => {
    const equalExpiry = signoff({ expiresAt: "2026-12-11T10:30:00.000Z" });
    expect(run(intent(), new Date("2026-12-11T10:30:00.000Z"), [fridayRule], [equalExpiry]).verdict).toBe("block");
  });

  it("compares sign-off expiry as an instant across UTC offsets", () => {
    const now = new Date("2026-12-11T10:30:00Z");
    const expiredOffset = signoff({ expiresAt: "2026-12-11T15:00:00+05:30" });
    const validOffset = signoff({ expiresAt: "2026-12-11T17:00:00+05:30" });
    expect(run(intent(), now, [fridayRule], [expiredOffset]).verdict).toBe("block");
    expect(run(intent(), now, [fridayRule], [validOffset]).verdict).toBe("allow");
  });

  it("uses the policy rule's configured days", () => {
    const thursdayOnly = [{ ...fridayRule, days: ["thursday"] }] as ReleaseRule[];
    expect(run(intent(), friday, thursdayOnly).verdict).toBe("allow");
    expect(run(intent(), thursday, thursdayOnly).verdict).toBe("block");
  });

  it("uses Asia/Kolkata across Thursday 23:59 and Friday 00:00", () => {
    expect(run(intent(), new Date("2026-12-10T18:29:00.000Z")).verdict).toBe("allow");
    expect(run(intent(), new Date("2026-12-10T18:30:00.000Z")).verdict).toBe("block");
  });

  it("throws a policy error when no release rule exists", () => {
    expect(() => run(intent(), friday, [])).toThrow(/release rule/i);
  });
});
