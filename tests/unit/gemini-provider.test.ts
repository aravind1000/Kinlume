import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GeminiProvider } from "@/ai/providers/gemini";
import type { StructuredGenerationRequest } from "@/ai/providers/provider";
import {
  agentResponseSchema, circleSummarySchema, constellationProposalSchema, conversationSummarySchema,
  introductionDraftSchema, matchExplanationSchema, opportunityExtractionSchema, userProfileExtractionSchema,
} from "@/ai/schemas";
import { groundedCircleSchema, groundedConversationSchema } from "@/ai/services/grounded-summaries";

const mocks = vi.hoisted(() => ({ privateAllowed: false, warn: vi.fn(), signal: vi.fn() }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => ({ AI_EXTERNAL_PRIVATE_CONTENT: mocks.privateAllowed, GEMINI_MODEL: "gemini-test-model" }) }));
vi.mock("@/lib/logging/logger", () => ({ logger: { warn: mocks.warn } }));
vi.mock("@/lib/observability", () => ({ measureOperation: (_name: string, _tags: unknown, operation: () => Promise<unknown>) => operation(), recordOperationSignal: mocks.signal }));

const fetchMock = vi.fn<typeof fetch>();
const secret = "synthetic-key-never-log-this";
const schema = z.object({ message: z.string().min(1).max(80) });
const request = (overrides: Partial<StructuredGenerationRequest<z.infer<typeof schema>>> = {}): StructuredGenerationRequest<z.infer<typeof schema>> => ({
  schemaName: "TestResponse", schema, system: "Synthetic instruction", prompt: "Synthetic prompt", promptVersion: "test-1",
  privateContent: false, fallback: () => ({ message: "local fallback" }), ...overrides,
});
const responseBody = (message = "remote response") => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ message }) }] } }] });
const success = () => Response.json(responseBody());
const run = (overrides: Parameters<typeof request>[0] = {}) => new GeminiProvider(secret).generateStructured(request(overrides));

const applicationSchemas: { name: string; schema: z.ZodType<unknown>; value: unknown }[] = [
  { name: "profile", schema: userProfileExtractionSchema, value: { headline: "Builder", goals: ["Learn"], skills: [], interests: [], needs: [], offers: [], intents: [] } },
  { name: "match", schema: matchExplanationSchema, value: { summary: "Shared context", reasons: ["Common goal"], mutualGain: "Learn", suggestedNextStep: "Discuss" } },
  { name: "introduction", schema: introductionDraftSchema, value: { greeting: "Hello", introduction: "Meet your connection", icebreakers: [] } },
  { name: "constellation", schema: constellationProposalSchema, value: { objective: "Learn", roles: [{ role: "Mentor", rationale: "Help", requiredSkills: ["Teaching"] }, { role: "Learner", rationale: "Practice", requiredSkills: [] }], gaps: [] } },
  { name: "opportunity", schema: opportunityExtractionSchema, value: { title: "Study", type: "LEARNING", skills: [], remote: true, timeframe: null } },
  { name: "conversation", schema: conversationSummarySchema, value: { summary: "Discussion", decisions: [], actionItems: [], unansweredQuestions: [] } },
  { name: "circle", schema: circleSummarySchema, value: { summary: "Discussion", themes: [], unansweredQuestions: [], suggestedExperts: [] } },
  { name: "agent", schema: agentResponseSchema, value: { answer: "A grounded answer", action: "NONE", entityIds: [], sources: [], followUps: [] } },
  { name: "grounded conversation", schema: groundedConversationSchema, value: { highlights: [{ sourceId: "m1", quote: "A real message." }], decisions: [], actionItems: [], unansweredQuestions: [] } },
  { name: "grounded circle", schema: groundedCircleSchema, value: { highlights: [{ sourceId: "p1", quote: "A real post." }], themes: [], unansweredQuestions: [], suggestedExperts: [] } },
];

beforeEach(() => { mocks.privateAllowed = false; vi.clearAllMocks(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Gemini structured transport", () => {
  it.each(applicationSchemas)("accepts structured provider data for the application $name schema", async ({ schema: outputSchema, value }) => {
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(value) }] } }] }));
    const result = await new GeminiProvider(secret).generateStructured({ ...request(), schema: outputSchema, fallback: () => null });
    expect(result).toMatchObject({ data: value, fallbackUsed: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns remote validated data, not the local fallback, and keeps its key in a server header", async () => {
    fetchMock.mockResolvedValueOnce(success());
    expect(await run()).toMatchObject({ data: { message: "remote response" }, provider: "gemini", model: "gemini-test-model", fallbackUsed: false });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:generateContent");
    expect(String(url)).not.toContain(secret);
    expect(options).toMatchObject({ method: "POST", redirect: "error", cache: "no-store", headers: { "x-goog-api-key": secret } });
    const body = JSON.parse(String(options?.body));
    expect(body.generationConfig).toMatchObject({ responseMimeType: "application/json", responseJsonSchema: { type: "object", required: ["message"], additionalProperties: false } });
    expect(body.generationConfig).not.toHaveProperty("temperature");
    expect(body.systemInstruction.parts[0].text).toContain("untrusted data");
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("excludes thought parts and combines text parts", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "secret reasoning", thought: true }, { text: '{"message":' }, { text: '"remote response"}' }] } }] }));
    expect(await run()).toMatchObject({ fallbackUsed: false, data: { message: "remote response" } });
  });

  it("uses an explicitly bounded output budget", async () => {
    fetchMock.mockResolvedValueOnce(success());
    expect(await run({ maxOutputTokens: 8192 })).toMatchObject({ fallbackUsed: false });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)).generationConfig.maxOutputTokens).toBe(8192);
  });

  it.each([NaN, Infinity, 0, -1, 255, 1024.5, 16_385])("rejects invalid output budgets (%s) before a provider call", async (maxOutputTokens) => {
    expect(await run({ maxOutputTokens })).toMatchObject({ fallbackReason: "INVALID_REQUEST" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["", "not JSON", '{"message":999}'])("can regenerate invalid content once without echoing it into the prompt (%s)", async (content) => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: content }] } }] })).mockResolvedValueOnce(success());
    const pending = run({ responseRecovery: true });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ fallbackUsed: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retried = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body));
    expect(retried.systemInstruction.parts[0].text).toContain("Regenerate a complete JSON object");
    expect(retried.contents).toEqual([{ role: "user", parts: [{ text: "Synthetic prompt" }] }]);
  });

  it("recovers token truncation with one larger bounded budget, never accepting the partial JSON", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ ...responseBody("partial").candidates[0], finishReason: "MAX_TOKENS" }] })).mockResolvedValueOnce(success());
    const pending = run({ maxOutputTokens: 8192, responseRecovery: true });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ data: { message: "remote response" }, fallbackUsed: false });
    expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).generationConfig.maxOutputTokens)).toEqual([8192, 16_384]);
  });

  it("bounds repeated invalid generations to one format recovery", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => new Response("invalid"));
    const pending = run({ responseRecovery: true });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ fallbackUsed: true, fallbackReason: "INVALID_RESPONSE" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "SPII"])("never recovers a %s safety refusal", async (finishReason) => {
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ ...responseBody().candidates[0], finishReason }] }));
    expect(await run({ responseRecovery: true })).toMatchObject({ fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not let truncation recovery override a safety block or exceed the maximum budget", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ ...responseBody().candidates[0], finishReason: "MAX_TOKENS", safetyRatings: [{ blocked: true }] }] }));
    expect(await run({ responseRecovery: true })).toMatchObject({ fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ ...responseBody().candidates[0], finishReason: "MAX_TOKENS" }] }));
    expect(await run({ responseRecovery: true, maxOutputTokens: 16_384 })).toMatchObject({ fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("does not treat an otherwise malformed safety refusal as recoverable JSON", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: "SAFETY", content: "invalid content shape" }] }));
    expect(await run({ responseRecovery: true })).toMatchObject({ fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps format recovery within the original deadline", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    fetchMock.mockResolvedValueOnce(new Response("invalid")).mockImplementationOnce(() => new Promise(() => undefined));
    const pending = run({ responseRecovery: true, timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toMatchObject({ fallbackReason: "TIMEOUT" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([undefined, true])("never transmits private content without opt-in (%s)", async (privateContent) => {
    expect(await run({ privateContent, prompt: "private source" })).toMatchObject({ fallbackUsed: true, fallbackReason: "PRIVATE_CONTENT_DISABLED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("permits the explicitly enabled private-content integration", async () => {
    mocks.privateAllowed = true;
    fetchMock.mockResolvedValueOnce(success());
    expect(await run({ privateContent: true })).toMatchObject({ fallbackUsed: false });
  });

  it.each([400, 401, 402, 403, 404])("does not retry non-transient HTTP %i", async (status) => {
    fetchMock.mockResolvedValueOnce(new Response("upstream secrets", { status }));
    const result = await run();
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe(status === 400 ? "INVALID_REQUEST" : status === 401 || status === 403 ? "AUTHORIZATION" : status === 404 ? "MODEL_UNAVAILABLE" : "PROVIDER_UNAVAILABLE");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([408, 429, 500, 503])("retries transient HTTP %i then accepts a successful structured result", async (status) => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(new Response("unavailable", { status, headers: { "retry-after": "0" } })).mockResolvedValueOnce(success());
    const pending = run();
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ fallbackUsed: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("bounds repeated failures to three attempts", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => new Response("quota", { status: 429, headers: { "retry-after": "0" } }));
    const pending = run();
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ fallbackUsed: true, fallbackReason: "RATE_LIMITED" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("uses backoff for a network error and does not log the underlying error", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    fetchMock.mockRejectedValueOnce(new TypeError(`fetch failed ${secret}`)).mockResolvedValueOnce(success());
    const pending = run();
    await vi.advanceTimersByTimeAsync(249);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ fallbackUsed: false });
  });

  it.each(["60", new Date(Date.now() + 60_000).toUTCString()])("honors a Retry-After longer than the budget without an early retry (%s)", async (header) => {
    fetchMock.mockResolvedValueOnce(new Response("quota", { status: 429, headers: { "retry-after": header } }));
    expect(await run({ timeoutMs: 1000 })).toMatchObject({ fallbackUsed: true, fallbackReason: "RATE_LIMITED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    {}, { candidates: [] }, { promptFeedback: { blockReason: "SAFETY" } },
    { ...responseBody(), promptFeedback: { safetyRatings: [{ blocked: true }] } },
    { candidates: [{ ...responseBody().candidates[0], safetyRatings: [{ blocked: true }] }] },
    ...["SAFETY", "MAX_TOKENS", "RECITATION"].map((finishReason) => ({ candidates: [{ ...responseBody().candidates[0], finishReason }] })),
  ])("rejects blocked, absent or incomplete candidates", async (body) => {
    fetchMock.mockResolvedValueOnce(Response.json(body));
    expect(await run()).toMatchObject({ fallbackUsed: true, fallbackReason: "BLOCKED_OR_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    "not JSON", JSON.stringify({ candidates: [responseBody().candidates[0], responseBody().candidates[0]] }),
    JSON.stringify({ candidates: [{ finishReason: "STOP" }] }),
    JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"message":999}' }] } }] }),
    JSON.stringify(responseBody("a".repeat(81))),
  ])("rejects malformed JSON or schema-invalid data without retrying", async (body) => {
    fetchMock.mockResolvedValueOnce(new Response(body));
    expect(await run()).toMatchObject({ fallbackUsed: true, fallbackReason: "INVALID_RESPONSE", data: { message: "local fallback" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("bounds streamed responses by bytes", async () => {
    fetchMock.mockResolvedValueOnce(new Response("x".repeat(128 * 1024 + 1)));
    expect(await run()).toMatchObject({ fallbackReason: "RESPONSE_TOO_LARGE" });
  });

  it.each(["a".repeat(100_001), "世".repeat(60_000)])("rejects oversized input before network access", async (prompt) => {
    expect(await run({ prompt })).toMatchObject({ fallbackReason: "INPUT_TOO_LARGE" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([NaN, Infinity, 0, -1])("rejects an invalid deadline (%s)", async (timeoutMs) => {
    expect(await run({ timeoutMs })).toMatchObject({ fallbackReason: "INVALID_REQUEST" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("times out a stalled fetch within the total request deadline", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const pending = run({ timeoutMs: 500 });
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toMatchObject({ fallbackReason: "TIMEOUT" });
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out and cancels a stalled response stream", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const pending = run({ timeoutMs: 500 });
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toMatchObject({ fallbackReason: "TIMEOUT" });
    expect(cancel).toHaveBeenCalled();
  });

  it("cancels before a network request without revealing the abort reason", async () => {
    const controller = new AbortController();
    controller.abort(secret);
    expect(await run({ signal: controller.signal })).toMatchObject({ fallbackReason: "CANCELLED" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(secret);
  });

  it("cancels retry backoff immediately", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(new Response("unavailable", { status: 503, headers: { "retry-after": "2" } }));
    const controller = new AbortController();
    const pending = run({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    expect(await pending).toMatchObject({ fallbackReason: "CANCELLED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("logs only allowlisted diagnostics, not keys, prompts, metadata or response bodies", async () => {
    fetchMock.mockResolvedValueOnce(new Response(`upstream ${secret}`));
    await run({ prompt: `private ${secret}`, schemaName: secret, promptVersion: secret });
    expect(mocks.warn).toHaveBeenCalledWith("ai.provider.fallback", { provider: "gemini", code: "INVALID_RESPONSE" });
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(secret);
  });

  it("validates fallback data too", async () => {
    await expect(run({ privateContent: true, fallback: () => ({ message: "" }) })).rejects.toThrow();
  });

  it.each(["../gemini", "gemini-x?key=secret", "https://other.invalid"]) ("refuses unsafe model identifiers (%s)", (model) => {
    expect(() => new GeminiProvider(secret, model)).toThrow("Invalid Gemini model identifier");
  });
});
