import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getEnv } from "@/lib/config/env";
import { ApiError } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({
  session: { userId: "viewer-id", role: "USER" as const, legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true },
  requireSession: vi.fn(),
  enforceRateLimit: vi.fn(),
  rateLimitKey: vi.fn(),
  submitFeedback: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session),
  requireSession: mocks.requireSession,
}));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));
vi.mock("@/server/services/connection-service", () => ({
  submitConnectionFeedback: mocks.submitFeedback,
}));
vi.mock("@/lib/db/prisma", () => ({
  prisma: { $queryRaw: mocks.queryRaw, notification: { updateMany: vi.fn() } },
}));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST as submitFeedback } from "@/app/api/connections/[id]/feedback/route";
import { GET as listNotifications } from "@/app/api/notifications/route";

const appOrigin = new URL(getEnv().NEXTAUTH_URL).origin;

function feedbackRequest() {
  return new NextRequest(`${appOrigin}/api/connections/connection-id/feedback`, {
    method: "POST",
    headers: { origin: appOrigin, "content-type": "application/json" },
    body: JSON.stringify({ rating: "USEFUL", reason: "We chose a concrete next step." }),
  });
}

describe("Task 7 private server route contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSession.mockResolvedValue(mocks.session);
    mocks.rateLimitKey.mockImplementation((_request: Request, scope: string, userId?: string) => `${scope}:${userId ?? "anonymous"}`);
    mocks.enforceRateLimit.mockResolvedValue(undefined);
    mocks.submitFeedback.mockResolvedValue({
      id: "internal-feedback-id",
      connectionId: "connection-id",
      userId: "viewer-id",
      rating: "USEFUL",
      reason: "We chose a concrete next step.",
      createdAt: new Date("2026-09-29T10:00:00.000Z"),
    });
    mocks.queryRaw.mockResolvedValueOnce([{
      id: "notification-id",
      userId: "viewer-id",
      actorId: "private-actor-id",
      type: "CONNECTION_ACCEPTED",
      title: "Connection accepted",
      body: "Your introduction is ready.",
      actionUrl: "/messages?conversation=conversation-id",
      metadata: { private: true },
      readAt: null,
      createdAt: new Date("2026-09-29T10:00:00.000Z"),
    }]).mockResolvedValueOnce([{ count: 1 }]);
  });

  it("rate-limits feedback by authenticated user before invoking the mutation service", async () => {
    mocks.enforceRateLimit.mockRejectedValueOnce(new ApiError(429, "RATE_LIMITED", "Too many requests"));

    const response = await submitFeedback(feedbackRequest(), { params: Promise.resolve({ id: "connection-id" }) });

    expect(response.status).toBe(429);
    expect(mocks.rateLimitKey).toHaveBeenCalledWith(expect.any(NextRequest), "connection-feedback", "viewer-id");
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
      limit: 30,
      windowMs: 60 * 60_000,
      key: "connection-feedback:viewer-id",
    });
    expect(mocks.submitFeedback).not.toHaveBeenCalled();
  });

  it("returns only the viewer-safe feedback rating and reason", async () => {
    const response = await submitFeedback(feedbackRequest(), { params: Promise.resolve({ id: "connection-id" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { feedback: { rating: "USEFUL", reason: "We chose a concrete next step." } } });
  });

  it("projects only the public notification allowlist through current moderation restrictions", async () => {
    const response = await listNotifications(
      new NextRequest(`${appOrigin}/api/notifications?limit=1`),
      { params: Promise.resolve({}) },
    );

    expect(response.status).toBe(200);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
    expect(await response.json()).toEqual({
      data: {
        notifications: [{
          id: "notification-id",
          type: "CONNECTION_ACCEPTED",
          title: "Connection accepted",
          body: "Your introduction is ready.",
          actionUrl: "/messages?conversation=conversation-id",
          readAt: null,
          createdAt: "2026-09-29T10:00:00.000Z",
        }],
        unreadCount: 1,
        nextCursor: null,
      },
    });
  });
});
