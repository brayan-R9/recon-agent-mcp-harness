import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CaseViewSchema } from "@recon/shared/schemas";
import { CaseDetails } from "./case-details.js";

describe("case trace text", () => {
  it("renders HTML in a message as literal text", () => {
    const item = CaseViewSchema.parse({
      id: "literal-html-case",
      createdAt: "2026-12-11T10:30:00.000Z",
      reconNow: "2026-12-11T10:30:00.000Z",
      simulatedClock: true,
      source: "test",
      message: "Try <script>alert('x')</script><b>bold</b>",
      intent: null,
      ruleIds: [],
      facts: { day: "friday", commit: null, signoff: false, signoffResult: "none" },
      verdict: "coach",
      response: { explanation: "Plain explanation", question: "Can it wait?" },
      degraded: false,
      steps: [],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      modelCalls: [],
      turns: [],
      rule: null,
      policySource: null
    });

    const markup = renderToStaticMarkup(createElement(CaseDetails, { item }));

    expect(markup).toContain("Try &lt;script&gt;alert(&#x27;x&#x27;)&lt;/script&gt;&lt;b&gt;bold&lt;/b&gt;");
    expect(markup).toContain(">COACH</span>");
    expect(markup).not.toContain("<script>");
    expect(markup).not.toContain("<b>bold</b>");
  });
});
