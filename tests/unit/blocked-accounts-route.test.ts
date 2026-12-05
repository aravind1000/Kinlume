import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, unauthenticated } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), requireSession: vi.fn(), rate: vi.fn(),
  list: vi.fn(), unblock: vi.fn(), legacyUnblock: vi.fn(), block: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession }));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.rate,
  rateLimitKey: (_request: Request, scope: string, userId: string) => `${scope}:${userId}`,
}));
vi.mock("@/server/services/blocked-account-service", () => ({ listBlockedAccounts: mocks.list, unblockAccountById: mocks.unblock }));
vi.mock("@/server/services/moderation-service", () => ({ blockUser: mocks.block, unblockUser: mocks.legacyUnblock }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET, DELETE, POST } from "@/app/api/blocks/route";

const context = { params: Promise.resolve({}) };
function request(method = "GET", body?: unknown, query = "", origin = "http://localhost:3000") {
  return new NextRequest(`http://localhost:3000/api/blocks${query}`, {
    method,
    headers: { "content-type": "application/json", origin },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("blocked accounts API security", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    const session = { userId: "viewer", role: "USER", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
    mocks.getSession.mockResolvedValue(session);
    mocks.requireSession.mockResolvedValue(session);
    mocks.list.mockResolvedValue({ blocks: [], nextCursor: null });
    mocks.unblock.mockResolvedValue({ unblocked: true, blockId: "own-block" });
    mocks.legacyUnblock.mockResolvedValue({ unblocked: true });
    mocks.block.mockResolvedValue({ id: "own-block" });
  });

  it("lists only the authenticated actor's blocks, throttled and private", async () => {
    const response = await GET(request("GET", undefined, "?limit=20&cursor=opaque"), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { blocks: [], nextCursor: null } });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.list).toHaveBeenCalledWith("viewer", { limit: 20, cursor: "opaque" });
    expect(mocks.rate).toHaveBeenCalledWith({ limit: 60, windowMs: 60_000, key: "blocks-list:viewer" });
  });

  it.each(["?limit=0", "?limit=51", "?limit=1.5", "?limit=wat", "?cursor=", "?userId=another-member", "?limit=1&limit=2", `?cursor=${"x".repeat(1_025)}`])("rejects invalid query %s", async (query) => {
    const response = await GET(request("GET", undefined, query), context);
    expect(response.status).toBe(422);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it.each([GET, DELETE])("requires authentication before reading or removing a block", async (handler) => {
    mocks.getSession.mockResolvedValue(null);
    mocks.requireSession.mockRejectedValue(unauthenticated());
    const response = await handler(request(handler === GET ? "GET" : "DELETE", handler === GET ? undefined : { blockId: "own-block" }), context);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.rate).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.unblock).not.toHaveBeenCalled();
  });

  it.each([GET, DELETE])("enforces rate limits before data access", async (handler) => {
    mocks.rate.mockRejectedValue(new ApiError(429, "RATE_LIMITED", "Try again later", undefined, { "retry-after": "30" }));
    const response = await handler(request(handler === GET ? "GET" : "DELETE", handler === GET ? undefined : { blockId: "own-block" }), context);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.unblock).not.toHaveBeenCalled();
  });

  it("unblocks by block ID and preserves the legacy user ID request", async () => {
    const response = await DELETE(request("DELETE", { blockId: "own-block" }), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { unblocked: true, blockId: "own-block" } });
    expect(mocks.unblock).toHaveBeenCalledWith("viewer", "own-block");
    expect(mocks.rate).toHaveBeenCalledWith({ limit: 60, windowMs: 60_000, key: "blocks-unblock:viewer" });
    const legacy = await DELETE(request("DELETE", { userId: "peer" }), context);
    expect(await legacy.json()).toEqual({ data: { unblocked: true } });
    expect(mocks.legacyUnblock).toHaveBeenCalledWith("viewer", "peer");
  });

  it.each([{}, { blockId: "" }, { blockId: "   " }, { blockId: 42 }, { blockId: "b", userId: "p" }, { blockId: "b", blockerId: "other" }, { blockId: "x".repeat(192) }])("rejects ambiguous, missing, or malformed targets %j", async (body) => {
    expect((await DELETE(request("DELETE", body), context)).status).toBe(422);
    expect(mocks.unblock).not.toHaveBeenCalled();
    expect(mocks.legacyUnblock).not.toHaveBeenCalled();
  });

  it("rejects cross-origin unblocks before service or rate-limit access", async () => {
    const response = await DELETE(request("DELETE", { blockId: "own-block" }, "", "https://untrusted.example"), context);
    expect([400, 403]).toContain(response.status);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.unblock).not.toHaveBeenCalled();
    expect(mocks.requireSession).not.toHaveBeenCalled();
    expect(mocks.rate).not.toHaveBeenCalled();
  });

  it("returns the same private not-found failure for missing or foreign IDs", async () => {
    mocks.unblock.mockRejectedValue(new ApiError(404, "NOT_FOUND", "Blocked account not found"));
    const response = await DELETE(request("DELETE", { blockId: "foreign" }), context);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ error: { code: "NOT_FOUND", message: "Blocked account not found" } });
  });

  it("preserves existing block creation", async () => {
    const response = await POST(request("POST", { userId: "peer", reason: "Unwanted messages" }), context);
    expect(response.status).toBe(201);
    expect(mocks.block).toHaveBeenCalledWith("viewer", "peer", "Unwanted messages");
  });
});
