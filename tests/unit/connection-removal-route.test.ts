import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { unauthenticated } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), requireSession: vi.fn(), remove: vi.fn(), rate: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession }));
vi.mock("@/server/services/connection-removal-service", () => ({ removeConnection: mocks.remove }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: (_request: Request, scope: string, actor: string) => `${scope}:${actor}` }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { POST } from "@/app/api/connections/[id]/remove/route";

const context = { params: Promise.resolve({ id: "connection" }) };
const input = { connectedAt: "2026-10-03T08:00:00.000Z" };
function request(body: unknown = input, origin = "http://localhost:3000") {
  return new NextRequest("http://localhost:3000/api/connections/connection/remove", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
}
beforeEach(() => {
  vi.resetAllMocks();
  const session = { userId: "viewer", role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true };
  mocks.getSession.mockResolvedValue(session); mocks.requireSession.mockResolvedValue(session);
  mocks.remove.mockResolvedValue({ removed: true, connectionId: "connection" });
});

it("binds removal to the session actor and the reviewed lifecycle with rate limiting", async () => {
  const response = await POST(request(), context);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { removed: true, connectionId: "connection" } });
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("viewer", "connection", input);
  expect(mocks.rate).toHaveBeenCalledWith({ limit: 30, windowMs: 60_000, key: "connection-remove:viewer" });
});
it.each([{}, { connectedAt: "invalid" }, { ...input, userId: "victim" }])("rejects missing/stale-shape confirmation or actor injection %j", async (body) => {
  expect((await POST(request(body), context)).status).toBe(422);
  expect(mocks.remove).not.toHaveBeenCalled();
});
it("requires an authenticated session", async () => {
  mocks.getSession.mockResolvedValue(null); mocks.requireSession.mockRejectedValue(unauthenticated());
  expect((await POST(request(), context)).status).toBe(401);
  expect(mocks.remove).not.toHaveBeenCalled();
});
it("rejects cross-origin removal before service work", async () => {
  expect((await POST(request(input, "https://untrusted.invalid"), context)).status).toBe(400);
  expect(mocks.remove).not.toHaveBeenCalled();
});
