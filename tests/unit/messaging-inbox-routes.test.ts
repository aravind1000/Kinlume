import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { unauthenticated } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), requireSession: vi.fn(), updateInbox: vi.fn(), react: vi.fn(), rateLimit: vi.fn(), deleteChat: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession }));
vi.mock("@/server/services/messaging-service", () => ({ updateConversationInbox: mocks.updateInbox, reactToMessage: mocks.react, deleteConversationForViewer: mocks.deleteChat }));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.rateLimit,
  rateLimitKey: (_request: Request, scope: string, userId?: string) => `${scope}:${userId}`,
}));
import { PATCH } from "@/app/api/conversations/[id]/inbox/route";
import { DELETE } from "@/app/api/messages/[id]/reactions/route";
import { DELETE as deleteConversation } from "@/app/api/conversations/[id]/route";

const session = { userId: "viewer", role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true };
const origin = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
const deletionId = "8651d165-4445-4c1a-8bb8-4ebd8dbe52fc";
function request(path: string, method: string, body: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, { method, headers: { origin: requestOrigin, host: new URL(origin).host, "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("inbox and reaction removal route guards", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.requireSession.mockResolvedValue(session);
    mocks.updateInbox.mockResolvedValue({ starred: true, archived: false, folder: "FOCUSED", markedUnread: false });
    mocks.react.mockResolvedValue({ emoji: "👍", mine: false, createdAt: null });
    mocks.deleteChat.mockResolvedValue({ deleted: true });
  });

  it("binds inbox changes to the session viewer and enforces a bounded per-viewer throttle", async () => {
    const response = await PATCH(request("/api/conversations/chat/inbox", "PATCH", { starred: true }), { params: Promise.resolve({ id: "chat" }) });
    expect(response.status).toBe(200);
    expect(mocks.updateInbox).toHaveBeenCalledWith("viewer", "chat", { starred: true });
    expect(mocks.rateLimit).toHaveBeenCalledWith({ limit: 90, windowMs: 60_000, key: "conversation-inbox:viewer" });
    expect(await response.json()).toMatchObject({ data: { inbox: { starred: true } } });
  });

  it.each([{}, { starred: true, userId: "peer" }, { folder: "SECRET" }])("rejects invalid inbox payloads", async (body) => {
    expect((await PATCH(request("/api/conversations/chat/inbox", "PATCH", body), { params: Promise.resolve({ id: "chat" }) })).status).toBe(422);
    expect(mocks.updateInbox).not.toHaveBeenCalled();
  });

  it("removes only the session viewer's selected reaction", async () => {
    const response = await DELETE(request("/api/messages/message/reactions", "DELETE", { emoji: "👍" }), { params: Promise.resolve({ id: "message" }) });
    expect(response.status).toBe(200);
    expect(mocks.react).toHaveBeenCalledWith("viewer", "message", "👍", false);
    expect(mocks.rateLimit).toHaveBeenCalledWith({ limit: 60, windowMs: 60_000, key: "message-reaction:viewer" });
  });

  it("rejects cross-origin inbox and reaction mutations before service access", async () => {
    expect((await PATCH(request("/api/conversations/chat/inbox", "PATCH", { starred: true }, "https://attacker.example"), { params: Promise.resolve({ id: "chat" }) })).status).toBe(400);
    expect((await DELETE(request("/api/messages/message/reactions", "DELETE", { emoji: "👍" }, "https://attacker.example"), { params: Promise.resolve({ id: "message" }) })).status).toBe(400);
    expect(mocks.requireSession).not.toHaveBeenCalled();
    expect(mocks.updateInbox).not.toHaveBeenCalled();
    expect(mocks.react).not.toHaveBeenCalled();
  });

  it("requires an authenticated member", async () => {
    mocks.getSession.mockResolvedValue(null);
    mocks.requireSession.mockRejectedValue(unauthenticated());
    expect((await PATCH(request("/api/conversations/chat/inbox", "PATCH", { starred: true }), { params: Promise.resolve({ id: "chat" }) })).status).toBe(401);
    expect(mocks.updateInbox).not.toHaveBeenCalled();
  });

  it("deletes only the session member's chat with origin and rate-limit protection", async () => {
    const response = await deleteConversation(request("/api/conversations/chat", "DELETE", { clientMutationId: deletionId }), { params: Promise.resolve({ id: "chat" }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { deleted: true } });
    expect(mocks.deleteChat).toHaveBeenCalledWith("viewer", "chat", deletionId);
    expect(mocks.rateLimit).toHaveBeenCalledWith({ limit: 30, windowMs: 60_000, key: "conversation-delete:viewer" });
  });

  it("rejects cross-origin and unauthenticated chat deletion", async () => {
    expect((await deleteConversation(request("/api/conversations/chat", "DELETE", {}, "https://attacker.example"), { params: Promise.resolve({ id: "chat" }) })).status).toBe(400);
    expect(mocks.deleteChat).not.toHaveBeenCalled();
    mocks.getSession.mockResolvedValue(null);
    mocks.requireSession.mockRejectedValue(unauthenticated());
    expect((await deleteConversation(request("/api/conversations/chat", "DELETE", {}), { params: Promise.resolve({ id: "chat" }) })).status).toBe(401);
    expect(mocks.deleteChat).not.toHaveBeenCalled();
  });

  it.each([{}, { clientMutationId: "not-a-uuid" }, { clientMutationId: deletionId, userId: "peer" }])("rejects invalid deletion receipts and caller-supplied ownership", async (input) => {
    expect((await deleteConversation(request("/api/conversations/chat", "DELETE", input), { params: Promise.resolve({ id: "chat" }) })).status).toBe(422);
    expect(mocks.deleteChat).not.toHaveBeenCalled();
  });
});
