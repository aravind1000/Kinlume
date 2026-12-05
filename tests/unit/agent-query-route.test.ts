import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), requireSession: vi.fn(), query: vi.fn(), rateLimit: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession }));
vi.mock("@/server/services/agent-service", () => ({ queryNexusAgent: mocks.query }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rateLimit, rateLimitKey: (_request: Request, scope: string, id: string) => `${scope}:${id}` }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { POST } from "@/app/api/agent/query/route";
const context = { params: Promise.resolve({}) };
const session = { userId: "viewer", role: "USER", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
const request = (body: unknown, origin = "http://localhost:3000") => new NextRequest("http://localhost:3000/api/agent/query", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => { vi.resetAllMocks(); mocks.getSession.mockResolvedValue(session); mocks.requireSession.mockResolvedValue(session); mocks.query.mockResolvedValue({ response: { answer: "Grounded records", sources: [] }, scope: "all", usage: { used: 1, remaining: 9 } }); });

describe("Agent query HTTP contract", () => {
  it("defaults scope for old clients and binds the authenticated user", async () => {
    const response = await POST(request({ query: " React " }), context);
    expect(response.status).toBe(200); expect(mocks.query).toHaveBeenCalledExactlyOnceWith("viewer", "React", "all");
    expect(mocks.rateLimit).toHaveBeenCalledExactlyOnceWith({ limit: 20, windowMs: 60_000, key: "agent-query:viewer" });
  });
  it("accepts explicit supported scopes", async () => {
    expect((await POST(request({ query: "React events", scope: "events" }), context)).status).toBe(200);
    expect(mocks.query).toHaveBeenCalledWith("viewer", "React events", "events");
  });
  it.each([{ query: "React", scope: "private" }, { query: "React", userId: "victim" }, { query: "x".repeat(2001) }, { query: " " }])("rejects invalid inputs without invoking AI", async (body) => {
    expect((await POST(request(body), context)).status).toBe(422); expect(mocks.query).not.toHaveBeenCalled();
  });
  it("requires a session before rate limiting or retrieval", async () => {
    mocks.getSession.mockResolvedValue(null); mocks.requireSession.mockRejectedValue(new ApiError(401, "UNAUTHENTICATED", "Authentication required"));
    expect((await POST(request({ query: "React" }), context)).status).toBe(401);
    expect(mocks.rateLimit).not.toHaveBeenCalled(); expect(mocks.query).not.toHaveBeenCalled();
  });
  it("rejects cross-origin writes without AI work", async () => {
    const response = await POST(request({ query: "React" }, "https://untrusted.example"), context);
    expect(response.status).toBe(400); expect(mocks.query).not.toHaveBeenCalled(); expect(mocks.requireSession).not.toHaveBeenCalled();
  });
  it("preserves rate-limit Retry-After responses and stops before query execution", async () => {
    mocks.rateLimit.mockRejectedValue(new ApiError(429, "RATE_LIMITED", "Try again shortly", undefined, { "retry-after": "60" }));
    const response = await POST(request({ query: "React", scope: "people" }), context);
    expect(response.status).toBe(429); expect(response.headers.get("retry-after")).toBe("60"); expect(mocks.query).not.toHaveBeenCalled();
  });
});
