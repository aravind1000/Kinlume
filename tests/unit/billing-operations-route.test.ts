import { NextRequest } from "next/server";
import { ApiError } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({ session: null as null | { userId: string; role: "USER" | "MODERATOR" | "ADMIN"; legalAcceptanceCurrent: boolean; emailVerified: boolean; onboardingCompleted: boolean }, health: vi.fn(), rate: vi.fn(), key: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session),
  requireSession: vi.fn(async () => { if (!mocks.session) throw new ApiError(401, "UNAUTHENTICATED", "Authentication required"); return mocks.session; }),
}));
vi.mock("@/server/services/billing-operations-service", () => ({ getBillingOperationsHealth: mocks.health }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: mocks.key }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET } from "@/app/api/admin/operations/billing/route";

const context = { params: Promise.resolve({}) };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.session = { userId: "admin", role: "ADMIN", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
  mocks.key.mockReturnValue("admin-billing-operations:admin");
  mocks.health.mockResolvedValue({ generatedAt: new Date("2026-09-30T12:00:00.000Z"), healthy: true });
});

it("returns private no-store billing operations health only to an ADMIN", async () => {
  const response = await GET(new NextRequest("http://localhost:3000/api/admin/operations/billing"), context);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.health).toHaveBeenCalledOnce();
});

it.each(["USER", "MODERATOR"] as const)("rejects %s before reading billing operations", async (role) => {
  mocks.session = { ...mocks.session!, role };
  const response = await GET(new NextRequest("http://localhost:3000/api/admin/operations/billing"), context);
  expect(response.status).toBe(403);
  expect(mocks.health).not.toHaveBeenCalled();
});
