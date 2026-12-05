import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, unauthenticated } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getSession: vi.fn(),
  requireCurrentLegalAcceptance: vi.fn(),
  requireVerified: vi.fn(),
  requireOnboarding: vi.fn(),
  enforceRateLimit: vi.fn(),
  rateLimitKey: vi.fn((_request: Request, scope: string, userId?: string) => `${scope}:${userId ?? "network"}`),
  sessionFindFirst: vi.fn(),
  hashStreamIpKey: vi.fn(() => "a".repeat(64)),
  createDependencies: vi.fn(() => ({ marker: "dependencies" })),
  openConnection: vi.fn(),
  createResponse: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
  getRequestTrustContext: vi.fn(() => ({
    mode: "single" as const,
    requestId: "11111111-1111-4111-8111-111111111111",
    clientIp: "127.0.0.1",
    host: "localhost",
    protocol: "http" as const,
    origin: "http://localhost",
  })),
  enforceCanonicalApiRequest: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "nexus_session",
  requireSession: mocks.requireSession,
  getSession: mocks.getSession,
}));
vi.mock("@/lib/auth/authorization", () => ({
  requireCurrentLegalAcceptance: mocks.requireCurrentLegalAcceptance,
  requireVerified: mocks.requireVerified,
  requireOnboarding: mocks.requireOnboarding,
}));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { session: { findFirst: mocks.sessionFindFirst } } }));
vi.mock("@/server/services/stream-lease", () => ({ hashStreamIpKey: mocks.hashStreamIpKey }));
vi.mock("@/server/services/event-stream-service", () => ({
  EVENT_STREAM_SCOPE: "engagement:v1",
  createProductionEventStreamDependencies: mocks.createDependencies,
  openEventStreamConnection: mocks.openConnection,
  createEventStreamHttpResponse: mocks.createResponse,
}));
vi.mock("@/lib/logging/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: mocks.loggerWarn, error: mocks.loggerError },
}));
vi.mock("@/lib/http/request-trust", () => ({
  getRequestTrustContext: mocks.getRequestTrustContext,
  enforceCanonicalApiRequest: mocks.enforceCanonicalApiRequest,
}));

import { GET, dynamic, maxDuration, runtime } from "@/app/api/events/stream/route";

const identity = {
  userId: "user-1",
  role: "USER",
  emailVerified: true,
  onboardingCompleted: true,
  legalAcceptanceCurrent: true,
};
const connection = {
  initialFrames: [],
  poll: vi.fn(),
  close: vi.fn(),
  currentSequence: vi.fn(() => 0n),
};

function request(path = "/api/events/stream", headers: HeadersInit = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    headers: { cookie: "nexus_session=session-token", "x-real-ip": "127.0.0.1", ...headers },
  });
}

function callGet(input: NextRequest): Promise<Response> {
  return GET(input, { params: Promise.resolve({}) });
}

describe("GET /api/events/stream", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSession.mockResolvedValue(identity);
    mocks.getSession.mockResolvedValue(identity);
    mocks.sessionFindFirst.mockResolvedValue({ id: "session-1", userId: identity.userId });
    mocks.openConnection.mockResolvedValue(connection);
    mocks.createResponse.mockReturnValue(new Response("stream", {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "private, no-cache, no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    }));
  });

  it("exports the required Node streaming configuration and opens an authenticated global cursor", async () => {
    expect(dynamic).toBe("force-dynamic");
    expect(runtime).toBe("nodejs");
    expect(maxDuration).toBe(60);

    const response = await callGet(request(
      "/api/events/stream?after=query-cursor&conversation=conversation_1",
      { "last-event-id": "header-cursor" },
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-cache, no-store, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(mocks.requireCurrentLegalAcceptance).toHaveBeenCalledWith(identity);
    expect(mocks.requireVerified).toHaveBeenCalledWith(identity);
    expect(mocks.requireOnboarding).toHaveBeenCalledWith(identity);
    expect(mocks.enforceRateLimit).toHaveBeenCalledTimes(2);
    expect(mocks.openConnection).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      sessionId: "session-1",
      cursorToken: "query-cursor",
      conversationId: "conversation_1",
      ipKey: "a".repeat(64),
      scope: "engagement:v1",
    }), { marker: "dependencies" });
    expect(mocks.createResponse).toHaveBeenCalledWith(expect.objectContaining({
      connection,
      signal: expect.any(AbortSignal),
    }));
  });

  it.each([
    "/api/events/stream?unknown=value",
    "/api/events/stream?after=one&after=two",
    "/api/events/stream?after=",
    "/api/events/stream?conversation=%20bad",
  ])("rejects malformed stream input before acquiring a lease: %s", async (path) => {
    const response = await callGet(request(path));
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("BAD_REQUEST");
    expect(mocks.enforceRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.openConnection).not.toHaveBeenCalled();
  });

  it("returns a generic authentication error when the cookie has no matching live session row", async () => {
    mocks.sessionFindFirst.mockResolvedValue(null);
    const response = await callGet(request());
    expect(response.status).toBe(401);
    expect((await response.json()).error).toMatchObject({
      code: "UNAUTHENTICATED",
      message: "Authentication required",
    });
    expect(mocks.openConnection).not.toHaveBeenCalled();
  });

  it("normalizes authentication and rate-limit failures before any streaming bytes", async () => {
    mocks.enforceRateLimit.mockRejectedValueOnce(new ApiError(
      429,
      "RATE_LIMITED",
      "Too many requests. Please try again shortly.",
      undefined,
      { "retry-after": "12" },
    ));
    const limited = await callGet(request());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("12");
    expect(mocks.openConnection).not.toHaveBeenCalled();

    mocks.requireSession.mockRejectedValueOnce(unauthenticated());
    const unauthenticatedResponse = await callGet(request());
    expect(unauthenticatedResponse.status).toBe(401);
    expect(mocks.openConnection).not.toHaveBeenCalled();
  });
});
