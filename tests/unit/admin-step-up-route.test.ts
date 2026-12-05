import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEnv } from "@/lib/config/env";

const mocks = vi.hoisted(() => ({
  session: {
    sessionId: "session_1",
    userId: "admin_1",
    role: "ADMIN" as const,
    legalAcceptanceCurrent: true,
    emailVerified: true,
    onboardingCompleted: true,
  },
  create: vi.fn(),
  setCookie: vi.fn(),
  rate: vi.fn(),
  key: vi.fn((_request: Request, scope: string, userId?: string) => `${scope}:${userId ?? "ip"}`),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session),
  requireSession: vi.fn(async () => mocks.session),
}));
vi.mock("@/server/services/admin-elevation-service", async (original) => ({
  ...await original<typeof import("@/server/services/admin-elevation-service")>(),
  createAdminElevation: mocks.create,
  setAdminElevationCookie: mocks.setCookie,
}));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: mocks.key }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from "@/app/api/admin/step-up/route";

const origin = new URL(getEnv().NEXTAUTH_URL).origin;
const context = { params: Promise.resolve({}) };

function request(includeOrigin = true) {
  return new NextRequest(`${origin}/api/admin/step-up`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(includeOrigin ? { origin } : {}) },
    body: JSON.stringify({ password: "correct horse battery staple", scopes: ["MODERATION_WRITE"] }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ token: "opaque-token", expiresAt: new Date("2026-09-30T12:10:00.000Z"), scopes: ["MODERATION_WRITE"] });
});

describe("administrator step-up route", () => {
  it("rate-limits by both IP and account before issuing a private cookie", async () => {
    const response = await POST(request(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.rate).toHaveBeenNthCalledWith(1, { limit: 8, windowMs: 15 * 60_000, key: "admin-step-up-ip:ip" });
    expect(mocks.rate).toHaveBeenNthCalledWith(2, { limit: 8, windowMs: 15 * 60_000, key: "admin-step-up-account:admin_1" });
    expect(mocks.create).toHaveBeenCalledWith(mocks.session, "correct horse battery staple", ["MODERATION_WRITE"]);
    expect(mocks.setCookie).toHaveBeenCalledWith(response, "opaque-token");
    expect(JSON.stringify(await response.json())).not.toContain("opaque-token");
  });

  it("rejects cross-origin requests before password verification", async () => {
    const response = await POST(request(false), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "BAD_REQUEST" } });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
