import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/config/env";
import { EmailProviderError, getEmailProvider } from "@/server/providers/email";

describe("transactional email transport", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const message = { to: "test@example.com", subject: "Verify account", text: "https://nexion.example/verify-email?token=test-value", tags: ["email-verification"] };
  const controller = new AbortController();
  const sendOptions = { idempotencyKey: "dispatch:email-job-1:attempt", signal: controller.signal };

  beforeEach(() => {
    vi.stubEnv("EMAIL_PROVIDER", "http");
    vi.stubEnv("EMAIL_API_KEY", "test-provider-key");
    vi.stubEnv("EMAIL_FROM", "Kinlume <verify@nexion.example>");
    resetEnvForTests();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetEnvForTests();
  });

  it("declares idempotent-send support and derives a stable provider key from the dispatch key", async () => {
    fetchMock.mockImplementation(async () => Response.json({ id: "provider-message-id" }));
    const provider = getEmailProvider();
    expect(provider.supportsIdempotentSend).toBe(true);
    expect(await provider.send(message, sendOptions)).toEqual({ messageId: "provider-message-id" });
    await provider.send({ ...message, text: "A frozen retry must not redefine provider identity" }, sendOptions);

    const first = fetchMock.mock.calls[0]![1]!;
    const second = fetchMock.mock.calls[1]![1]!;
    const firstHeaders = new Headers(first.headers);
    const secondHeaders = new Headers(second.headers);
    expect(firstHeaders.get("idempotency-key")).toMatch(/^nexion-email-[a-f0-9]{64}$/);
    expect(firstHeaders.get("idempotency-key")).toBe(secondHeaders.get("idempotency-key"));
    expect(firstHeaders.get("idempotency-key")).not.toContain("test-value");
    expect(first.signal).toBe(controller.signal);
    expect(JSON.parse(first.body as string)).toMatchObject({ from: "Kinlume <verify@nexion.example>", to: ["test@example.com"] });
  });

  it.each([
    [408, "TIMEOUT"],
    [429, "RATE_LIMITED"],
    [500, "UNAVAILABLE"],
    [503, "UNAVAILABLE"],
  ] as const)("classifies HTTP %i as retryable %s", async (status, code) => {
    fetchMock.mockResolvedValue(new Response(null, { status }));
    await expect(getEmailProvider().send(message, sendOptions)).rejects.toMatchObject({ name: "EmailProviderError", code, retryable: true });
  });

  it("bounds a provider Retry-After hint without exposing its response", async () => {
    fetchMock.mockResolvedValue(new Response("private provider response", { status: 429, headers: { "retry-after": "999999" } }));
    await expect(getEmailProvider().send(message, sendOptions)).rejects.toMatchObject({ code: "RATE_LIMITED", retryable: true, retryAfterMs: 21_600_000 });
  });

  it("classifies ordinary provider 4xx rejection as permanent", async () => {
    fetchMock.mockResolvedValue(new Response("private provider response", { status: 422 }));
    await expect(getEmailProvider().send(message, sendOptions)).rejects.toMatchObject({ code: "REJECTED", retryable: false });
  });

  it.each([{}, { id: "" }, { id: 123 }, null])("treats malformed provider acceptance as retryable without trusting payload %j", async (payload) => {
    fetchMock.mockResolvedValue(Response.json(payload));
    await expect(getEmailProvider().send(message, sendOptions)).rejects.toMatchObject({ code: "INVALID_RESPONSE", retryable: true });
  });

  it("honors caller cancellation and never exposes provider credentials", async () => {
    const aborted = new AbortController();
    aborted.abort();
    fetchMock.mockRejectedValue(new Error("Authorization test-provider-key private-recipient@example.com"));
    const rejection = getEmailProvider().send(message, { ...sendOptions, signal: aborted.signal });
    await expect(rejection).rejects.toMatchObject({ code: "ABORTED", retryable: true, message: "Email delivery was interrupted" });
    await expect(rejection).rejects.not.toThrow(/test-provider-key|private-recipient/i);
  });

  it("preserves a timeout abort reason for provider telemetry classification", async () => {
    const timedOut = AbortSignal.abort(new DOMException("provider timeout", "TimeoutError"));

    await expect(getEmailProvider().send(message, { ...sendOptions, signal: timedOut }))
      .rejects.toMatchObject({ code: "TIMEOUT", retryable: true, message: "Email delivery timed out" });
  });

  it("uses a sanitized typed provider error shape", () => {
    const error = new EmailProviderError("UNAVAILABLE", true, "Email delivery is temporarily unavailable");
    expect(error).toMatchObject({ name: "EmailProviderError", code: "UNAVAILABLE", retryable: true });
  });
});
