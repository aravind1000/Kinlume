import { NextRequest } from "next/server";
import { ApiError } from "@/lib/http/errors";

type Session = {
  userId: string;
  role: "USER" | "MODERATOR" | "ADMIN";
  legalAcceptanceCurrent: boolean;
  emailVerified: boolean;
  onboardingCompleted: boolean;
};

const mocks = vi.hoisted(() => ({
  session: null as Session | null,
  health: vi.fn(),
  enforceRateLimit: vi.fn(),
  rateLimitKey: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session),
  requireSession: vi.fn(async () => {
    if (!mocks.session) throw new ApiError(401, "UNAUTHENTICATED", "Authentication required");
    return mocks.session;
  }),
}));
vi.mock("@/server/services/email-operations-service", () => ({ getEmailOperationsHealth: mocks.health }));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET } from "@/app/api/admin/operations/email/route";

const context = { params: Promise.resolve({}) };
const url = "http://localhost:3000/api/admin/operations/email";
const result = {
  generatedAt: new Date("2026-09-30T12:00:00.000Z"),
  healthy: true,
  healthCodes: [],
  thresholds: { maximumDueDispatches: 1_000, maximumOldestDueAgeSeconds: 900, maximumHealthyRunAgeSeconds: 900 },
  queue: { jobs: { counts: {}, due: 0, oldestDueAgeSeconds: null }, dispatches: { counts: {}, due: 0, oldestDueAgeSeconds: null }, oldestDueAgeSeconds: null, errorCodes: [] },
  lease: { active: false, heartbeatAt: null, expiresAt: null },
  worker: { state: "SUCCEEDED", lastStartedAt: null, lastCompletedAt: null, lastHealthyCheckAt: null, lastHealthyApplyAt: null, lastInterruptedAt: null, lastErrorCode: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session = {
    userId: "admin-1",
    role: "ADMIN",
    legalAcceptanceCurrent: true,
    emailVerified: true,
    onboardingCompleted: true,
  };
  mocks.health.mockResolvedValue(result);
  mocks.rateLimitKey.mockReturnValue("admin-email-operations:admin-1");
  mocks.enforceRateLimit.mockResolvedValue(undefined);
});

it("returns private no-store email operations health to an ADMIN", async () => {
  const response = await GET(new NextRequest(url), context);

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ data: JSON.parse(JSON.stringify(result)) });
  expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
    limit: 120,
    windowMs: 60 * 60_000,
    key: "admin-email-operations:admin-1",
  });
  expect(mocks.health).toHaveBeenCalledOnce();
});

it.each(["USER", "MODERATOR"] as const)("rejects a %s before querying operational state", async (role) => {
  mocks.session = { ...mocks.session!, role };

  const response = await GET(new NextRequest(url), context);

  expect(response.status).toBe(403);
  expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
  expect(mocks.health).not.toHaveBeenCalled();
});

it("rejects an unauthenticated request before querying operational state", async () => {
  mocks.session = null;

  const response = await GET(new NextRequest(url), context);

  expect(response.status).toBe(401);
  expect(mocks.health).not.toHaveBeenCalled();
});

it("rate-limits the ADMIN read before querying operational state", async () => {
  mocks.enforceRateLimit.mockRejectedValueOnce(new ApiError(429, "RATE_LIMITED", "Too many requests"));

  const response = await GET(new NextRequest(url), context);

  expect(response.status).toBe(429);
  expect(mocks.health).not.toHaveBeenCalled();
});
