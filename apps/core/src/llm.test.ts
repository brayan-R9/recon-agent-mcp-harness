import { APIConnectionTimeoutError, BadRequestError, InternalServerError, RateLimitError } from "openai";
import { describe, expect, it, vi } from "vitest";
import { IntentSchema, type Intent } from "@recon/shared";
import { createModelProvider, fallbackIntent, type ModelClient } from "./llm.js";

const validIntent: Intent = {
  kind: "release_question",
  environment: "production",
  target_day: "friday",
  claims_approval: false
};

function response(parsed: unknown, usage = { input_tokens: 100, output_tokens: 20, total_tokens: 120, input_tokens_details: {}, output_tokens_details: {} }, output: unknown[] = []) {
  return {
    id: "resp-test",
    object: "response",
    created_at: 1,
    status: "completed",
    output,
    output_parsed: parsed,
    usage
  };
}

function fakeClient(implementation: (...args: unknown[]) => Promise<unknown>) {
  const parse = vi.fn(implementation);
  const client = { responses: { parse } } as unknown as ModelClient;
  return { client, parse };
}

function environment(overrides: Record<string, string> = {}) {
  return {
    OPENAI_API_KEY: "test-key",
    RECON_MODEL: "gpt-6-luna",
    RECON_REASONING_EFFORT: "high",
    ...overrides
  };
}

describe("OpenAI model provider", () => {
  it("redacts intent input and passes the typed Responses API options", async () => {
    const { client, parse } = fakeClient(async () => response(validIntent));
    const provider = createModelProvider(environment(), client);
    const result = await provider.classify("Ship Friday with API_KEY=secret-value");

    expect(result.value).toEqual(IntentSchema.parse(validIntent));
    expect(provider.config).toMatchObject({
      inputUsdPerMillionTokens: 0.10,
      outputUsdPerMillionTokens: 0.50
    });
    expect(parse).toHaveBeenCalledTimes(1);
    const request = parse.mock.calls[0]?.[0] as {
      model: string;
      reasoning: { effort: string };
      store: boolean;
      max_output_tokens: number;
      input: Array<{ role: string; content: string }>;
      text: { format: { name: string; type: string } };
    };
    expect(request).toMatchObject({
      model: "gpt-6-luna",
      reasoning: { effort: "high" },
      store: false,
      max_output_tokens: 512,
      text: { format: { name: "recon_intent", type: "json_schema" } }
    });
    expect(request.input.map((message) => message.role)).toEqual(["system", "user"]);
    expect(request.input[0]?.content).not.toContain("Ship Friday");
    expect(request.input[1]?.content).toContain("<user_text_json>");
    expect(request.input[1]?.content).toContain("[REDACTED]");
    expect(request.input[1]?.content).not.toContain("secret-value");
  });

  it("sends only the supplied policy context to wording and reply calls", async () => {
    const { client, parse } = fakeClient(async () => response({
      explanation: "Friday releases need sign-off.",
      question: "Can this wait?",
      citedPageIds: ["releases"]
    }));
    const provider = createModelProvider(environment(), client);
    await provider.writeWording({
      message: "Push Friday",
      policyContext: "release body and goal line",
      allowedPageIds: ["releases", "goals"]
    });
    await provider.reply({ answer: "We can wait.", policyContext: "matched rule and goal only" });

    expect(parse).toHaveBeenCalledTimes(2);
    const wording = parse.mock.calls[0]?.[0] as { input: Array<{ role: string; content: string }> };
    expect(wording.input.map((message) => message.role)).toEqual(["system", "developer", "user"]);
    expect(wording.input[1]?.content).toContain("release body and goal line");
    expect(wording.input[1]?.content).not.toContain("other-policy");
    expect(wording.input[2]?.content).toContain("Push Friday");
    const reply = parse.mock.calls[1]?.[0] as { input: Array<{ role: string; content: string }> };
    expect(reply.input[1]?.content).toContain("matched rule and goal only");
    expect(reply.input[2]?.content).toContain("We can wait.");
  });

  it("retries once after a timeout and records each attempt's usage and cost", async () => {
    const { client, parse } = fakeClient(async () => response(validIntent));
    parse
      .mockRejectedValueOnce(new APIConnectionTimeoutError({ message: "request timed out" }))
      .mockResolvedValueOnce(response(validIntent));
    const provider = createModelProvider(environment({
      RECON_INPUT_USD_PER_MILLION_TOKENS: "2",
      RECON_OUTPUT_USD_PER_MILLION_TOKENS: "10"
    }), client);

    const result = await provider.classify("release Friday");
    expect(parse).toHaveBeenCalledTimes(2);
    expect(result.value).toEqual(validIntent);
    expect(result.calls.map((call) => call.outcome)).toEqual(["retry", "success"]);
    expect(result.calls[0]).toMatchObject({ usageAvailable: false, inputTokens: 0, outputTokens: 0, costUsd: 0 });
    expect(result.calls[1]).toMatchObject({ usageAvailable: true, inputTokens: 100, outputTokens: 20, costUsd: 0.0004 });
  });

  it("does not retry schema failures or refusals", async () => {
    const { client, parse } = fakeClient(async () => response(null));
    parse
      .mockResolvedValueOnce(response(null))
      .mockResolvedValueOnce(response(null, undefined, [{
        type: "message",
        content: [{ type: "refusal", refusal: "refused" }]
      }]));
    const provider = createModelProvider(environment(), client);

    const invalid = await provider.classify("release Friday");
    const refused = await provider.classify("release Friday");
    expect(parse).toHaveBeenCalledTimes(2);
    expect(invalid.calls[0]?.outcome).toBe("invalid_output");
    expect(refused.calls[0]?.outcome).toBe("refusal");
  });

  it.each([
    { name: "429", error: new RateLimitError(429, {}, "rate limited", new Headers()), calls: 2 },
    { name: "5xx", error: new InternalServerError(503, {}, "server unavailable", new Headers()), calls: 2 },
    { name: "400", error: new BadRequestError(400, {}, "bad request", new Headers()), calls: 1 }
  ])("retries only the supported HTTP errors ($name)", async ({ error, calls }) => {
    const { client, parse } = fakeClient(async () => response(validIntent));
    parse.mockRejectedValueOnce(error).mockResolvedValueOnce(response(validIntent));
    const provider = createModelProvider(environment(), client);

    const result = await provider.classify("release Friday");
    expect(parse).toHaveBeenCalledTimes(calls);
    if (calls === 2) expect(result.value).toEqual(validIntent);
    else expect(result.value).toBeNull();
  });

  it("redacts provider errors before adding them to trace call data", async () => {
    const { client } = fakeClient(async () => {
      throw new Error("OPENAI_API_KEY=private-secret provider failed");
    });
    const provider = createModelProvider(environment(), client);
    const result = await provider.classify("hello");

    expect(result.value).toBeNull();
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]?.error).toContain("[REDACTED]");
    expect(result.calls[0]?.error).not.toContain("private-secret");
  });

  it("requires explicit pricing for a non-default model", () => {
    expect(() => createModelProvider(environment({ RECON_MODEL: "another-model" }), fakeClient(async () => response(validIntent)).client))
      .toThrow("Both RECON_INPUT_USD_PER_MILLION_TOKENS and RECON_OUTPUT_USD_PER_MILLION_TOKENS are required");
  });

  it("uses no_rule fallback for text without a release term", () => {
    expect(fallbackIntent("Rename this variable")).toMatchObject({
      kind: "other",
      environment: "unknown",
      target_day: "unspecified"
    });
    expect(fallbackIntent("Ship to production on Friday")).toMatchObject({
      kind: "release_question",
      target_day: "friday"
    });
  });
});
