import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  requireSession: vi.fn(),
  setTyping: vi.fn(),
  enforceRateLimit: vi.fn(),
  rateLimitKey: vi.fn((_request: Request, scope: string, userId?: string) => `${scope}:${userId}`),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession }));
vi.mock("@/server/services/messaging-service", () => ({ setTyping: mocks.setTyping }));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));

import { POST } from "@/app/api/conversations/[id]/typing/route";

const session = {
  userId: "viewer_1",
  role: "USER",
  emailVerified: true,
  onboardingCompleted: true,
  legalAcceptanceCurrent: true,
};
const context = { params: Promise.resolve({ id: "conversation_1" }) };
const allowedOrigin = process.env.NEXTAUTH_URL ?? "http://localhost:3000";

function request(body: unknown, origin = allowedOrigin): NextRequest {
  return new NextRequest(`${allowedOrigin}/api/conversations/conversation_1/typing`, {
    method: "POST",
    headers: { origin, host: new URL(allowedOrigin).host, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("typing mutation route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.requireSession.mockResolvedValue(session);
    mocks.setTyping.mockResolvedValue({
      conversationId: "conversation_1",
      userId: "viewer_1",
      typing: true,
      occurredAt: "2026-09-30T09:00:00.000Z",
      expiresInSeconds: 10,
    });
  });

  it("binds the authenticated member and random per-tab key under a bounded rate limit", async () => {
    const clientInstanceKey = "97ad9445-b166-48f1-a059-73f15fd17ef1";
    const response = await POST(request({ typing: true, clientInstanceKey }), context);
    expect(response.status).toBe(200);
    expect(mocks.setTyping).toHaveBeenCalledWith("viewer_1", "conversation_1", true, clientInstanceKey);
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
      limit: 120,
      windowMs: 60_000,
      key: "conversation-typing:viewer_1",
    });
  });

  it("rejects missing tab identity before invoking the service", async () => {
    const response = await POST(request({ typing: true }), context);
    expect(response.status).toBe(422);
    expect(mocks.setTyping).not.toHaveBeenCalled();
  });

  it("rejects cross-origin mutation attempts before session or service access", async () => {
    const response = await POST(request({
      typing: true,
      clientInstanceKey: "97ad9445-b166-48f1-a059-73f15fd17ef1",
    }, "https://attacker.example"), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "BAD_REQUEST" } });
    expect(mocks.requireSession).not.toHaveBeenCalled();
    expect(mocks.setTyping).not.toHaveBeenCalled();
  });
});
