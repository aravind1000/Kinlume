import { NextRequest } from "next/server";
import { ApiError } from "@/lib/http/errors";

type Session = { userId: string; role: "USER" | "MODERATOR" | "ADMIN"; legalAcceptanceCurrent: boolean; emailVerified: boolean; onboardingCompleted: boolean };
const mocks = vi.hoisted(() => ({ session: null as Session | null, health: vi.fn(), limit: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session),
  requireSession: vi.fn(async () => { if (!mocks.session) throw new ApiError(401, "UNAUTHENTICATED", "Authentication required"); return mocks.session; }),
}));
vi.mock("@/server/services/operations-health-service", () => ({ getOperationsHealth: mocks.health }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.limit, rateLimitKey: () => "operations:admin" }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET } from "@/app/api/admin/operations/route";
const call = () => GET(new NextRequest("http://localhost:3000/api/admin/operations"), { params: Promise.resolve({}) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session = { userId: "admin", role: "ADMIN", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
  mocks.health.mockResolvedValue({ queues: [] });
  mocks.limit.mockResolvedValue(undefined);
});

it("returns private no-store aggregates only to administrators", async () => {
  const response = await call();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.health).toHaveBeenCalledWith(mocks.session);
  expect(mocks.limit).toHaveBeenCalledWith({ limit: 120, windowMs: 3_600_000, key: "operations:admin" });
});

it.each([null, "USER", "MODERATOR"] as const)("denies %s before collecting operations data", async (role) => {
  mocks.session = role ? { ...mocks.session!, role } : null;
  const response = await call();
  expect(response.status).toBe(role ? 403 : 401);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.health).not.toHaveBeenCalled();
});

it("returns an uncached service-unavailable response on collection failure", async () => {
  mocks.health.mockRejectedValueOnce(new ApiError(503, "INTERNAL_ERROR", "Operations health is temporarily unavailable"));
  const response = await call();
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});
