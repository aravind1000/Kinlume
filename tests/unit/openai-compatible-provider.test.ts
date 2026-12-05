import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { OpenAICompatibleProvider } from "@/ai/providers/openai-compatible";
import type { StructuredGenerationRequest } from "@/ai/providers/provider";

const mocks = vi.hoisted(() => ({ privateAllowed: false, warn: vi.fn() }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => ({ AI_EXTERNAL_PRIVATE_CONTENT: mocks.privateAllowed }) }));
vi.mock("@/lib/logging/logger", () => ({ logger: { warn: mocks.warn } }));
vi.mock("@/lib/observability", () => ({ measureOperation: (_name: string, _tags: unknown, operation: () => Promise<unknown>) => operation(), recordOperationSignal: vi.fn() }));
const fetchMock = vi.fn<typeof fetch>();
const schema = z.object({ message: z.string().trim().min(1).max(80) });
const secret = "synthetic-private-secret";
const request = (overrides: Partial<StructuredGenerationRequest<z.infer<typeof schema>>> = {}): StructuredGenerationRequest<z.infer<typeof schema>> => ({
  schemaName: "Response", schema, system: "Synthetic instructions", prompt: "Synthetic question", promptVersion: "1", privateContent: false, fallback: () => ({ message: "local fallback" }), ...overrides,
});
const success = (finish_reason: string | undefined = "stop", content = '{"message":"remote answer"}') => Response.json({ choices: [{ finish_reason, message: { content } }] });
const run = (overrides: Parameters<typeof request>[0] = {}) => new OpenAICompatibleProvider(secret, "https://provider.invalid/v1", "test-model").generateStructured(request(overrides));
beforeEach(() => { mocks.privateAllowed = false; vi.clearAllMocks(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("bounded OpenAI-compatible structured transport", () => {
  it.each(["stop", undefined])("accepts complete data with finish reason %s", async (reason) => {
    fetchMock.mockResolvedValueOnce(reason === undefined ? Response.json({ choices: [{ message: { content: '{"message":"remote answer"}' } }] }) : success(reason));
    expect(await run({ maxOutputTokens: 8192 })).toMatchObject({ fallbackUsed: false, data: { message: "remote answer" } });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://provider.invalid/v1/chat/completions");
    expect(options).toMatchObject({ redirect: "error", cache: "no-store" });
    const body = JSON.parse(String(options?.body));
    expect(body.max_tokens).toBe(8192);
    expect(body.messages[0].content).toContain('"maxLength":80');
  });

  it("denies private context unless explicitly enabled", async () => {
    expect(await run({ privateContent: true })).toMatchObject({ fallbackReason: "PRIVATE_CONTENT_DISABLED" });
    expect(fetchMock).not.toHaveBeenCalled();
    mocks.privateAllowed = true;
    fetchMock.mockResolvedValueOnce(success());
    expect(await run({ privateContent: true })).toMatchObject({ fallbackUsed: false });
  });

  it.each(["length", "content_filter", "tool_calls"])("rejects explicit %s completion even when content parses", async (reason) => {
    fetchMock.mockResolvedValueOnce(success(reason));
    expect(await run()).toMatchObject({ fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries token truncation once with a bounded larger budget", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(success("length")).mockResolvedValueOnce(success());
    const pending = run({ responseRecovery: true, maxOutputTokens: 8192 });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ fallbackUsed: false });
    expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).max_tokens)).toEqual([8192, 16_384]);
  });

  it.each(["", " ", "malformed JSON", '{"message":42}'])("can recover malformed content once (%s)", async (content) => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(success("stop", content)).mockResolvedValueOnce(success());
    const pending = run({ responseRecovery: true });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ fallbackUsed: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never retries a refusal or content filter", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: null, refusal: secret } }] }));
    expect(await run({ responseRecovery: true })).toMatchObject({ fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    fetchMock.mockResolvedValueOnce(success("content_filter"));
    expect(await run({ responseRecovery: true })).toMatchObject({ fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(secret);
  });

  it.each([0, 255, 16_385, NaN, Infinity])("rejects invalid output budget %s", async (maxOutputTokens) => {
    expect(await run({ maxOutputTokens })).toMatchObject({ fallbackReason: "INVALID_REQUEST" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bounds streamed bytes and does not retry oversized output", async () => {
    fetchMock.mockResolvedValueOnce(new Response("x".repeat(128 * 1024 + 1)));
    expect(await run({ responseRecovery: true })).toMatchObject({ fallbackReason: "RESPONSE_TOO_LARGE" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels a stalled body at the total deadline", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const pending = run({ timeoutMs: 500 });
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toMatchObject({ fallbackReason: "TIMEOUT" });
    expect(cancel).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a stalled fetch and never reveals the cancellation reason", async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const controller = new AbortController();
    const pending = run({ signal: controller.signal });
    controller.abort(secret);
    expect(await pending).toMatchObject({ fallbackReason: "CANCELLED" });
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(secret);
  });

  it("honors Retry-After without retrying early beyond the deadline", async () => {
    fetchMock.mockResolvedValueOnce(new Response(secret, { status: 429, headers: { "retry-after": "60" } }));
    expect(await run({ timeoutMs: 1000 })).toMatchObject({ fallbackReason: "RATE_LIMITED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.warn).toHaveBeenCalledWith("ai.provider.fallback", { provider: "openai-compatible", code: "RATE_LIMITED" });
  });
});
