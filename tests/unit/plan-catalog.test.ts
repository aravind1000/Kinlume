import { NextRequest } from "next/server";
import { getPlanLimits } from "@/domain/plans";
import { getRegionalPlanPrice, PRICING_CURRENCIES, type PricingCurrency } from "@/domain/plans/pricing";

const payment = vi.hoisted(() => ({
  provider: { name: "stripe-compatible", getPrice: vi.fn() },
  session: { current: null as null | { userId: string; role: "USER"; legalAcceptanceCurrent: boolean; emailVerified: boolean; onboardingCompleted: boolean } },
}));
vi.mock("@/server/providers/payment", () => ({ getPaymentProvider: () => payment.provider }));
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn(async () => payment.session.current) }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getPublicPlanCatalog } from "@/server/services/plan-catalog-service";
import { GET } from "@/app/api/plans/route";
import { apiRoute } from "@/lib/http/route";

const proPrice = { amount: 1375, currency: "EUR", interval: "month" as const };
const elitePrice = { amount: 4200, currency: "USD", interval: "month" as const };

beforeEach(() => {
  payment.session.current = null;
  payment.provider.name = "stripe-compatible";
  payment.provider.getPrice.mockReset();
  payment.provider.getPrice.mockImplementation(async (code: string) => code === "PRO" ? proPrice : elitePrice);
});

it("shows regional catalog amounts for mock paid plans without changing provider identity", async () => {
  payment.provider.name = "mock";
  payment.provider.getPrice.mockImplementation(async (code: "PRO" | "ELITE" | "BUSINESS", options: { preferredCurrency: PricingCurrency }) => getRegionalPlanPrice(code, options.preferredCurrency));
  const catalog = await getPublicPlanCatalog("INR");
  expect(catalog.provider).toBe("mock");
  for (const code of ["PRO", "ELITE", "BUSINESS"] as const) {
    expect(catalog.plans.find((plan) => plan.code === code)).toMatchObject({ code, price: getRegionalPlanPrice(code, "INR"), available: true, launchStatus: "AVAILABLE" });
  }
});

it("returns only public plan fields and exact provider prices", async () => {
  const catalog = await getPublicPlanCatalog();
  expect(Object.keys(catalog).sort()).toEqual(["plans", "provider"]);
  expect(catalog.provider).toBe("stripe-compatible");
  expect(catalog.plans.map((plan) => plan.code)).toEqual(["FREE", "PRO", "ELITE", "BUSINESS"]);
  for (const plan of catalog.plans) {
    expect(Object.keys(plan).sort()).toEqual(["available", "code", "launchStatus", "limits", "name", "price"]);
    expect(plan.limits).toEqual(getPlanLimits(plan.code));
  }
  expect(catalog.plans[0]).toMatchObject({ code: "FREE", price: null, available: true, launchStatus: "AVAILABLE" });
  expect(catalog.plans[1]?.price).toEqual(proPrice);
  expect(catalog.plans[2]?.price).toEqual(elitePrice);
  expect(catalog.plans[3]).toMatchObject({ code: "BUSINESS", price: elitePrice, available: true, launchStatus: "AVAILABLE" });
  expect(payment.provider.getPrice.mock.calls.map(([code]) => code)).toEqual(["PRO", "ELITE", "BUSINESS"]);
  expect(payment.provider.getPrice.mock.calls.every(([, options]) => options.preferredCurrency === "USD")).toBe(true);
});

it("does not overwrite a real provider amount or currency with the requested display preference", async () => {
  const catalog = await getPublicPlanCatalog("INR");
  expect(catalog.plans[1]?.price).toEqual(proPrice);
  expect(catalog.plans[2]?.price).toEqual(elitePrice);
  expect(payment.provider.getPrice).toHaveBeenCalledWith("PRO", { preferredCurrency: "INR" });
});

it("keeps Free and Elite available when the Pro price lookup fails", async () => {
  payment.provider.getPrice.mockImplementation(async (code: string) => {
    if (code === "PRO") throw new Error("private provider failure");
    return elitePrice;
  });
  const catalog = await getPublicPlanCatalog();
  expect(catalog.plans[0]).toMatchObject({ code: "FREE", available: true });
  expect(catalog.plans[1]).toMatchObject({ code: "PRO", price: null, available: false });
  expect(catalog.plans[2]).toMatchObject({ code: "ELITE", price: elitePrice, available: true });
  expect(JSON.stringify(catalog)).not.toContain("private provider failure");
});

it("serves the same minimized catalog without a session", async () => {
  const response = await GET(new NextRequest("http://localhost:3000/api/plans"), { params: Promise.resolve({}) });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const payload = await response.json();
  expect(Object.keys(payload)).toEqual(["data"]);
  expect(Object.keys(payload.data).sort()).toEqual(["plans", "provider"]);
  expect(payload.data.plans[3]).toMatchObject({ code: "BUSINESS", available: true, launchStatus: "AVAILABLE" });
});

it.each(PRICING_CURRENCIES)("accepts the supported %s pricing preference on the public API", async (currency) => {
  const response = await GET(new NextRequest(`http://localhost:3000/api/plans?currency=${currency}`), { params: Promise.resolve({}) });
  expect(response.status).toBe(200);
  expect(payment.provider.getPrice).toHaveBeenCalledWith("PRO", { preferredCurrency: currency });
});

it.each(["currency=", "currency=inr", "currency=INR%20", "currency=ZZZ", "currency=USD&currency=INR", "currency=USD&currency=USD"])("rejects ambiguous or unsupported public price queries: %s", async (query) => {
  const response = await GET(new NextRequest(`http://localhost:3000/api/plans?${query}`), { params: Promise.resolve({}) });
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("BAD_REQUEST");
  expect(payment.provider.getPrice).not.toHaveBeenCalled();
});

it.each([
  { emailVerified: false, onboardingCompleted: false },
  { emailVerified: true, onboardingCompleted: false },
])("serves public pricing with an incomplete session: %o", async (flags) => {
  payment.session.current = { userId: "user1", role: "USER", legalAcceptanceCurrent: true, ...flags };
  const response = await GET(new NextRequest("http://localhost:3000/api/plans"), { params: Promise.resolve({}) });
  expect(response.status).toBe(200);
  expect((await response.json()).data.plans).toHaveLength(4);
});

it("keeps verification gating on neighboring member routes", async () => {
  payment.session.current = { userId: "user1", role: "USER", legalAcceptanceCurrent: true, emailVerified: false, onboardingCompleted: false };
  const guarded = apiRoute(async () => Response.json({ ok: true }));
  const response = await guarded(new NextRequest("http://localhost:3000/api/plans/private"), { params: Promise.resolve({}) });
  expect(response.status).toBe(403);
  expect((await response.json()).error.code).toBe("EMAIL_VERIFICATION_REQUIRED");
});
