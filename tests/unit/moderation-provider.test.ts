import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeterministicModerationProvider,
  HttpModerationProvider,
  ModerationProviderError,
} from "@/server/providers/moderation";

const originalFetch = global.fetch;

function response(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("moderation provider contract", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns deterministic ALLOW, FLAG, and HOLD decisions without echoing content", async () => {
    const provider = new DeterministicModerationProvider();

    await expect(provider.checkText("Building an education product")).resolves.toMatchObject({
      decision: "ALLOW",
      allowed: true,
      labels: [],
      provider: "deterministic-local",
    });
    await expect(provider.checkText("Send me your credit card number")).resolves.toMatchObject({
      decision: "FLAG",
      allowed: true,
      labels: ["sensitive_financial_request"],
    });
    const held = await provider.checkText("You should kill yourself");
    expect(held).toMatchObject({ decision: "HOLD", allowed: false, labels: ["self_harm_harassment"] });
    expect(JSON.stringify(held)).not.toContain("kill yourself");
  });

  it("sends a bounded request with no redirects and parses a strict response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({
      decision: "FLAG",
      labels: ["spam"],
      confidence: 0.84,
      requestId: "req_123",
    }));
    global.fetch = fetchMock;
    const provider = new HttpModerationProvider({
      endpoint: "https://moderation.example/v1/evaluate",
      apiKey: "secret-provider-key",
      model: "safety-v1",
    });

    await expect(provider.checkText({ text: "Repeated promotional message", surface: "CIRCLE_POST" })).resolves.toMatchObject({
      decision: "FLAG",
      allowed: true,
      labels: ["spam"],
      confidence: 0.84,
      providerRequestId: "req_123",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.headers).toMatchObject({ authorization: "Bearer secret-provider-key" });
    expect(JSON.parse(String(init.body))).toEqual({
      type: "text",
      model: "safety-v1",
      surface: "CIRCLE_POST",
      content: "Repeated promotional message",
    });
  });

  it.each([429, 500, 503])("retries HTTP %s once and succeeds", async (status) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ error: "provider detail must not escape" }, status))
      .mockResolvedValueOnce(response({ decision: "ALLOW", labels: [], confidence: 0.9 }));
    global.fetch = fetchMock;
    const provider = new HttpModerationProvider({ endpoint: "https://moderation.example/check", apiKey: "key", model: "model" });

    const pending = provider.checkText("safe content");
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ decision: "ALLOW", attempts: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry ordinary 4xx responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ message: "bad request with secret-provider-key" }, 400));
    global.fetch = fetchMock;
    const provider = new HttpModerationProvider({ endpoint: "https://moderation.example/check", apiKey: "secret-provider-key", model: "model" });

    await expect(provider.checkText("content that must not appear in the error")).rejects.toMatchObject({
      name: "ModerationProviderError",
      code: "REJECTED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(provider.checkText("content that must not appear in the error")).rejects.not.toThrow(/secret-provider-key|content that must not appear/i);
  });

  it("fails closed on malformed, oversized, and non-finite output", async () => {
    const cases = [
      response({ decision: "MAYBE", labels: [], confidence: 0.5 }),
      response({ decision: "ALLOW", labels: ["x".repeat(65)], confidence: 0.5 }),
      response({ decision: "ALLOW", labels: [], confidence: "NaN" }),
      new Response("x".repeat(65_537), { status: 200, headers: { "content-type": "application/json" } }),
    ];
    const fetchMock = vi.fn();
    global.fetch = fetchMock;
    const provider = new HttpModerationProvider({ endpoint: "https://moderation.example/check", apiKey: "key", model: "model" });

    for (const candidate of cases) {
      fetchMock.mockResolvedValueOnce(candidate);
      await expect(provider.checkText("private input")).rejects.toBeInstanceOf(ModerationProviderError);
    }
  });

  it("rejects unsafe endpoint shapes before sending content", () => {
    for (const endpoint of [
      "http://moderation.example/check",
      "https://user:password@moderation.example/check",
      "https://moderation.example/check#secret",
      "https://moderation.example/check?key=value",
    ]) {
      expect(() => new HttpModerationProvider({ endpoint, apiKey: "key", model: "model" })).toThrow(/endpoint/i);
    }
  });

  it("supports sanitized image bytes without accepting original upload metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ decision: "ALLOW", labels: [], confidence: 0.98 }));
    global.fetch = fetchMock;
    const provider = new HttpModerationProvider({ endpoint: "https://moderation.example/check", apiKey: "key", model: "model" });
    const bytes = Buffer.from([1, 2, 3, 4]);

    await provider.checkImage({ bytes, mimeType: "image/webp", surface: "PROFILE_AVATAR" });
    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(body).toEqual({ type: "image", model: "model", surface: "PROFILE_AVATAR", mimeType: "image/webp", contentBase64: "AQIDBA==" });
  });
});
