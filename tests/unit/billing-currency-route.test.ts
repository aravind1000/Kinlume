import { NextRequest } from "next/server";
import { PRICING_CURRENCIES } from "@/domain/plans/pricing";
import { unauthenticated } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), requireSession: vi.fn(), enforceRateLimit: vi.fn(), overview: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.enforceRateLimit }));
vi.mock("@/server/services/billing-service", () => ({ getBillingOverview: mocks.overview }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET } from "@/app/api/billing/route";

const context = { params: Promise.resolve({}) };
const request = (query = "") => new NextRequest(`http://localhost:3000/api/billing${query ? `?${query}` : ""}`);

beforeEach(() => {
  vi.resetAllMocks();
  const session = { userId: "owner", role: "USER", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
  mocks.getSession.mockResolvedValue(session);
  mocks.requireSession.mockResolvedValue(session);
  mocks.overview.mockResolvedValue({ provider: "mock", plans: [] });
});

it("defaults to USD while retaining authentication and the per-account read limit", async () => {
  const response = await GET(request(), context);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(mocks.requireSession).toHaveBeenCalledOnce();
  expect(mocks.enforceRateLimit).toHaveBeenCalledWith({ key: "billing-read:owner", limit: 30, windowMs: 60_000 });
  expect(mocks.overview).toHaveBeenCalledWith("owner", "USD");
});

it.each(PRICING_CURRENCIES)("passes the validated %s preference to this account's overview", async (currency) => {
  const response = await GET(request(`currency=${currency}`), context);
  expect(response.status).toBe(200);
  expect(mocks.overview).toHaveBeenCalledWith("owner", currency);
});

it.each(["currency=", "currency=inr", "currency=ZZZ", "currency=INR%20", "currency=INR&currency=USD", "currency=USD&currency=USD"])("rejects unsupported or ambiguous currency queries: %s", async (query) => {
  const response = await GET(request(query), context);
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("BAD_REQUEST");
  expect(mocks.overview).not.toHaveBeenCalled();
});

it("never returns another account's billing overview without authentication", async () => {
  mocks.getSession.mockResolvedValue(null);
  mocks.requireSession.mockRejectedValue(unauthenticated());
  const response = await GET(request("currency=INR"), context);
  expect(response.status).toBe(401);
  expect(mocks.overview).not.toHaveBeenCalled();
});
