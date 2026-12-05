import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { unauthenticated } from "@/lib/http/errors";
const mocks = vi.hoisted(() => ({ session: vi.fn(), requireSession: vi.fn(), delivered: vi.fn(), read: vi.fn(), rate: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.session, requireSession: mocks.requireSession }));
vi.mock("@/server/services/messaging-service", () => ({ acknowledgeMessageDelivery: mocks.delivered, markConversationRead: mocks.read }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: (_request: Request, key: string, userId: string) => `${key}:${userId}` }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { POST as delivered } from "@/app/api/conversations/[id]/delivered/route";
import { POST as read } from "@/app/api/conversations/[id]/read/route";
const context = { params: Promise.resolve({ id: "chat" }) };
const request = (kind: string, body?: unknown, origin = "http://localhost:3000") => new NextRequest(`http://localhost:3000/api/conversations/chat/${kind}`, { method: "POST", headers: { origin, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
beforeEach(() => {
  vi.resetAllMocks();
  const viewer = { userId: "viewer", role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true };
  mocks.session.mockResolvedValue(viewer); mocks.requireSession.mockResolvedValue(viewer);
  mocks.delivered.mockResolvedValue({ acknowledged: 2 }); mocks.read.mockResolvedValue({ readAt: new Date("2026-01-01T00:00:00Z") });
});
describe("receipt API authorization and exact batches", () => {
  it("binds delivery acknowledgement to the session viewer and bounded rate", async () => {
    expect((await delivered(request("delivered", { messageIds: ["one", "two"] }), context)).status).toBe(200);
    expect(mocks.delivered).toHaveBeenCalledExactlyOnceWith("viewer", "chat", ["one", "two"]);
    expect(mocks.rate).toHaveBeenCalledWith({ key: "message-delivered:viewer", limit: 120, windowMs: 60_000 });
  });
  it("accepts explicit read IDs but preserves legacy empty reads without fabricated receipts", async () => {
    expect((await read(request("read", { messageIds: ["one"] }), context)).status).toBe(200);
    expect(mocks.read).toHaveBeenLastCalledWith("viewer", "chat", ["one"]);
    expect((await read(request("read"), context)).status).toBe(200);
    expect(mocks.read).toHaveBeenLastCalledWith("viewer", "chat", undefined);
    expect((await read(request("read", {}), context)).status).toBe(200);
    expect(mocks.read).toHaveBeenLastCalledWith("viewer", "chat", undefined);
  });
  it("accepts a genuinely empty POST stream without requiring Content-Type", async () => {
    const emptyStreamRequest = new NextRequest("http://localhost:3000/api/conversations/chat/read", { method: "POST", headers: { origin: "http://localhost:3000", "content-length": "0" }, body: "" });
    expect(emptyStreamRequest.body).not.toBeNull();
    expect((await read(emptyStreamRequest, context)).status).toBe(200);
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith("viewer", "chat", undefined);
  });
  it.each([
    ["garbage", "application/json", 400],
    ["{}", "text/plain", 415],
    [JSON.stringify({ messageIds: [] }), "application/json", 422],
    [JSON.stringify({ unexpected: true }), "application/json", 422],
  ])("does not treat a malformed nonempty read payload as a legacy watermark", async (body, contentType, status) => {
    const malformed = new NextRequest("http://localhost:3000/api/conversations/chat/read", { method: "POST", headers: { origin: "http://localhost:3000", "content-type": contentType }, body });
    expect((await read(malformed, context)).status).toBe(status);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it.each([{}, { messageIds: [] }, { messageIds: Array(101).fill("one") }, { messageIds: ["one"], userId: "victim" }, { upToMessageId: "one" }])("rejects invalid or overbroad ACK data", async (body) => {
    expect((await delivered(request("delivered", body), context)).status).toBe(422);
    expect(mocks.delivered).not.toHaveBeenCalled();
  });
  it("denies cross-origin and unauthenticated acknowledgement", async () => {
    expect((await delivered(request("delivered", { messageIds: ["one"] }, "https://attacker.example"), context)).status).toBe(400);
    mocks.session.mockResolvedValue(null); mocks.requireSession.mockRejectedValue(unauthenticated());
    expect((await delivered(request("delivered", { messageIds: ["one"] }), context)).status).toBe(401);
    expect(mocks.delivered).not.toHaveBeenCalled();
  });
});
