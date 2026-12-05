import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { unauthenticated } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), requireSession: vi.fn(), withdraw: vi.fn(), rate: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession }));
vi.mock("@/server/services/connection-service", () => ({ withdrawConnectionRequest: mocks.withdraw }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: (_request: Request, scope: string, userId: string) => `${scope}:${userId}` }));
import { POST } from "@/app/api/connections/requests/[id]/withdraw/route";

const origin = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
const context = { params: Promise.resolve({ id: "request_1" }) };
function request(requestOrigin = origin) {
  return new NextRequest(`${origin}/api/connections/requests/request_1/withdraw`, {
    method: "POST", headers: { origin: requestOrigin, host: new URL(origin).host },
  });
}

describe("withdraw connection request route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    const session = { userId: "viewer_1", role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true };
    mocks.getSession.mockResolvedValue(session); mocks.requireSession.mockResolvedValue(session);
    mocks.withdraw.mockResolvedValue({ withdrawn: true });
  });
  it("uses the session actor and applies a bounded mutation rate", async () => {
    const response = await POST(request(), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { withdrawn: true } });
    expect(mocks.withdraw).toHaveBeenCalledWith("viewer_1", "request_1");
    expect(mocks.rate).toHaveBeenCalledWith({ limit: 60, windowMs: 60_000, key: "connection-withdraw:viewer_1" });
  });
  it("rejects cross-origin mutations before service access", async () => {
    expect((await POST(request("https://untrusted.example"), context)).status).toBe(400);
    expect(mocks.withdraw).not.toHaveBeenCalled();
  });
  it("requires an authenticated session", async () => {
    mocks.getSession.mockResolvedValue(null); mocks.requireSession.mockRejectedValue(unauthenticated());
    expect((await POST(request(), context)).status).toBe(401);
    expect(mocks.withdraw).not.toHaveBeenCalled();
  });
});
