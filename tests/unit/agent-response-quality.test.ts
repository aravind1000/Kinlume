import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentResponseSchema } from "@/ai/schemas";
import { localAgentAnswer, suggestedAgentQueries } from "@/domain/agent-response";

const mocks = vi.hoisted(() => ({ generate: vi.fn(), prompt: vi.fn(), audit: vi.fn(), env: { AI_PROVIDER: "gemini", AI_EXTERNAL_PRIVATE_CONTENT: true } }));
vi.mock("@/ai/providers", () => ({ getAIProvider: () => ({ generateStructured: mocks.generate }) }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => mocks.env }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { aIPromptVersion: { upsert: mocks.prompt }, aIRequest: { create: mocks.audit } } }));
import { answerAgentQueryAudited } from "@/ai/services/nexus-ai";

const sources = [{ type: "user", id: "public-designer", label: "Taylor - Product designer", evidence: ["Public skill: UX research", "Public skill: Product design"] }];
beforeEach(() => {
  vi.clearAllMocks(); mocks.env.AI_PROVIDER = "gemini"; mocks.env.AI_EXTERNAL_PRIVATE_CONTENT = true;
  mocks.prompt.mockResolvedValue({ id: "prompt-version" });
});

describe("useful agent answers and truthful generation provenance", () => {
  it.each(["", "  ", "\n\t"])("rejects an empty or whitespace reply %j", (answer) => {
    expect(agentResponseSchema.safeParse({ ...localAgentAnswer("Design", sources), answer }).success).toBe(false);
  });
  it("supports detailed answers beyond the previous UI/server 1500-character limit", () => {
    const result = agentResponseSchema.safeParse({ ...localAgentAnswer("Design", sources), answer: "Useful grounded explanation. ".repeat(120) });
    expect(result.success).toBe(true);
    expect(agentResponseSchema.safeParse({ ...localAgentAnswer("Design", sources), answer: "x".repeat(8001) }).success).toBe(false);
  });
  it("provides concrete evidence, limitations and next steps even without an external provider", () => {
    const answer = localAgentAnswer("Find a designer", sources, { scope: "people", term: "design" });
    expect(answer.answer).toContain("Public skill: UX research");
    expect(answer.answer).toContain("Suggested next step");
    expect(answer.answer).toContain("Nothing has been sent");
    expect(answer.answer.length).toBeGreaterThan(400);
    expect(answer.sources).toEqual([{ type: "user", id: "public-designer", label: "Taylor - Product designer" }]);
  });
  it("makes zero-result answers actionable without inventing people or actions", () => {
    const response = localAgentAnswer("Find a team", [], { scope: "people", term: "Python" });
    expect(response.sources).toEqual([]); expect(response.entityIds).toEqual([]);
    expect(response.answer).toContain("could not find a grounded result");
    expect(response.answer).toContain("Try a more focused search");
    expect(response.answer).toContain("Human Compiler");
    expect(response.followUps).toEqual(['Find people with "Python"']);
  });
  it("keeps suggestions self-contained, scoped and bounded", () => {
    expect(suggestedAgentQueries("React", "events")).toEqual(['Find events about "React"']);
    expect(suggestedAgentQueries("", "all")).toEqual([]);
    expect(suggestedAgentQueries("long ".repeat(200), "all").every((query) => query.length <= 160)).toBe(true);
  });
  it("requests a larger bounded budget and audits actual provider use, not private text", async () => {
    const response = localAgentAnswer("Find a designer", sources);
    mocks.generate.mockResolvedValue({ data: response, provider: "gemini", model: "synthetic-model", fallbackUsed: false, durationMs: 5 });
    const result = await answerAgentQueryAudited("Find a designer", sources, "viewer", { scope: "people", term: "design" });
    expect(result.provenance).toEqual({ mode: "AI", provider: "gemini" });
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 8192, timeoutMs: 25000, responseRecovery: true, promptVersion: "2.0.0" }));
    expect(mocks.audit).toHaveBeenCalledWith({ data: expect.objectContaining({ provider: "GEMINI", status: "SUCCEEDED", usedFallback: false }) });
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toMatch(/Find a designer|Taylor|UX research/);
  });
  it("labels provider errors as fallback and preserves useful local results", async () => {
    const response = localAgentAnswer("Find a designer", sources);
    mocks.generate.mockResolvedValue({ data: response, provider: "gemini", model: "synthetic-model", fallbackUsed: true, fallbackReason: "TIMEOUT", durationMs: 25000 });
    const result = await answerAgentQueryAudited("Find a designer", sources);
    expect(result.provenance.mode).toBe("FALLBACK"); expect(result.response).toEqual(response);
  });
  it("never bypasses external-content consent to get a longer answer", async () => {
    mocks.env.AI_EXTERNAL_PRIVATE_CONTENT = false;
    const result = await answerAgentQueryAudited("Find a designer", sources);
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(result.provenance.mode).toBe("LOCAL");
    expect(result.provenance.notice).toContain("External AI is disabled");
    expect(result.response.answer.length).toBeGreaterThan(400);
  });
});
