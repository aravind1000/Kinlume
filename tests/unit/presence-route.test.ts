import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  requireSession: vi.fn(),
  heartbeat: vi.fn(),
  snapshot: vi.fn(),
  enforceRateLimit: vi.fn(),
  rateLimitKey: vi.fn((_request: Request, scope: string, userId?: string) => `${scope}:${userId}`),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: mocks.getSession,
  requireSession: mocks.requireSession,
}));
vi.mock("@/server/services/presence-service", () => ({
  heartbeatPresence: mocks.heartbeat,
  getPresenceSnapshot: mocks.snapshot,
}));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));

import { GET, POST } from "@/app/api/presence/route";

const session = {
  userId: "viewer_1",
  role: "USER",
  emailVerified: true,
  onboardingCompleted: true,
  legalAcceptanceCurrent: true,
};
const context = { params: Promise.resolve({}) };
const allowedOrigin = process.env.NEXTAUTH_URL ?? "http://localhost:3000";

function request(path = "/api/presence", method = "GET"): NextRequest {
  return new NextRequest(`${allowedOrigin}${path}`, {
    method,
    headers: method === "POST" ? { origin: allowedOrigin, host: new URL(allowedOrigin).host } : undefined,
  });
}

describe("presence route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.requireSession.mockResolvedValue(session);
    mocks.heartbeat.mockResolvedValue({ online: true, expiresInSeconds: 60 });
    mocks.snapshot.mockResolvedValue({ onlineUserIds: ["peer_1"] });
  });

  it("heartbeats the authenticated user with a bounded throttle", async () => {
    const response = await POST(request("/api/presence", "POST"), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { online: true, expiresInSeconds: 60 } });
    expect(mocks.heartbeat).toHaveBeenCalledWith("viewer_1");
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
      limit: 6,
      windowMs: 60_000,
      key: "presence-heartbeat:viewer_1",
    });
  });

  it("returns a privacy-filtered snapshot for repeated userId parameters", async () => {
    const response = await GET(request("/api/presence?userId=peer_1&userId=peer_2"), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { onlineUserIds: ["peer_1"] } });
    expect(mocks.snapshot).toHaveBeenCalledWith("viewer_1", ["peer_1", "peer_2"]);
  });

  it("rejects unknown query keys before querying presence", async () => {
    const response = await GET(request("/api/presence?ids=peer_1"), context);
    expect(response.status).toBe(400);
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });
});
