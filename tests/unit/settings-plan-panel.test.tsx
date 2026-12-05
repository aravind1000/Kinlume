// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_LIMITS, type ProductPlan } from "@/domain/plans/limits";
import { billingFeatures, type Billing, type BillingSubscription } from "@/components/nexus/billing-data";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
import { SettingsPlanPanel } from "@/components/nexus/settings-plan-panel";
import { NexusApiError } from "@/components/nexus/api-client";

function overview(planCode: ProductPlan = "FREE"): Billing {
  return {
    generatedAt: "2026-10-01T12:00:00.000Z", provider: "mock", planCode, canManage: false, canCancel: false,
    managedSubscription: null, subscriptions: [], checkoutStatus: "AVAILABLE", checkoutPlanCode: null, subscriptionCycles: null,
    baseLimits: { ...PLAN_LIMITS[planCode] }, limits: { ...PLAN_LIMITS[planCode] },
    referralBonuses: { DAILY_DISCOVERY: 0, AI_QUERY: 0, ADVANCED_SEARCH: 0, HUMAN_COMPILER: 0, OPPORTUNITY_FEATURE: 0 },
    plans: (["FREE", "PRO", "ELITE", "BUSINESS"] as const).map((code) => ({ code, name: code[0] + code.slice(1).toLowerCase(), limits: { ...PLAN_LIMITS[code] }, available: code !== "BUSINESS", launchStatus: code === "BUSINESS" ? "COMING_SOON" : "AVAILABLE", price: null })),
    usageRecords: billingFeatures.map(({ key }) => ({ type: key, quantity: key === "DAILY_DISCOVERY" ? 3 : 0, windowStart: "2026-10-01T00:00:00.000Z", windowEnd: key === "DAILY_DISCOVERY" ? "2026-10-02T00:00:00.000Z" : "2026-11-01T00:00:00.000Z" })),
  };
}
function subscription(overrides: Partial<BillingSubscription> = {}): BillingSubscription {
  return { id: "current-subscription", provider: "mock", billingStatus: "ACTIVE", currentPeriodStart: "2026-10-01T00:00:00.000Z", currentPeriodEnd: "2026-11-01T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z", cancelAtPeriodEnd: false, plan: { code: "PRO", name: "Pro" }, ...overrides };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((accept) => { resolve = accept; }); return { promise, resolve }; }

beforeEach(() => { vi.resetAllMocks(); mocks.request.mockResolvedValue(overview()); });
afterEach(cleanup);

describe("Settings plan overview", () => {
  it("shows loading without inventing a plan or hiding the billing route", () => {
    mocks.request.mockReturnValue(new Promise(() => {}));
    render(<SettingsPlanPanel />);
    expect(screen.getByRole("status").textContent).toMatch(/Loading your current plan/);
    expect(screen.queryByRole("heading", { name: /Kinlume/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Plans & billing" }).getAttribute("href")).toBe("/billing");
  });

  it("uses the current billing entitlement and two real usage highlights", async () => {
    render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/billing", { signal: expect.any(AbortSignal) });
    expect(screen.getByText("3 / 5")).toBeDefined(); expect(screen.getByText("0 / 20")).toBeDefined();
    expect(screen.getAllByRole("progressbar")).toHaveLength(2);
    expect(screen.getByRole("progressbar", { name: "Daily discoveries used" }).getAttribute("value")).toBe("3");
    expect(screen.getByRole("progressbar", { name: "AI conversations used" }).getAttribute("max")).toBe("20");
    expect(screen.getByText(/no payment is collected/)).toBeDefined();
  });

  it("links directly to comparison, all usage, subscription details, and referrals", async () => {
    render(<SettingsPlanPanel />); await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.getByRole("link", { name: "Compare plans" }).getAttribute("href")).toBe("/billing?tab=compare");
    expect(screen.getByRole("link", { name: "View all usage" }).getAttribute("href")).toBe("/billing?tab=usage");
    expect(screen.getByRole("link", { name: "Subscription details" }).getAttribute("href")).toBe("/billing?tab=subscription");
    expect(screen.getByRole("link", { name: "Your referrals" }).getAttribute("href")).toBe("/referrals");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("includes earned referral allowances rather than only base plan limits", async () => {
    const data = overview(); data.referralBonuses.DAILY_DISCOVERY = 10; data.limits.DAILY_DISCOVERY = 15;
    data.referralBonuses.AI_QUERY = 5; data.limits.AI_QUERY = 25; mocks.request.mockResolvedValue(data);
    render(<SettingsPlanPanel />); await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.getByText("3 / 15")).toBeDefined(); expect(screen.getByText("0 / 25")).toBeDefined();
    expect(screen.getByText(/Includes 10 referral bonus/)).toBeDefined(); expect(screen.getByText(/Includes 5 referral bonus/)).toBeDefined();
  });

  it("renders daily and monthly server reset dates in UTC", async () => {
    render(<SettingsPlanPanel />); await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.getByText("Resets Oct 2, 2026 (UTC)")).toBeDefined();
    expect(screen.getByText("Resets Nov 1, 2026 (UTC)")).toBeDefined();
  });

  it("shows over-limit usage truthfully while keeping a bounded progress meter", async () => {
    const data = overview(); data.usageRecords = data.usageRecords.map((record) => record.type === "DAILY_DISCOVERY" ? { ...record, quantity: 8 } : record); mocks.request.mockResolvedValue(data);
    render(<SettingsPlanPanel />); await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.getByText("8 / 5")).toBeDefined();
    expect(screen.getByRole("progressbar", { name: "Daily discoveries used" }).getAttribute("value")).toBe("5");
  });

  it("does not create fake percentage meters for unlimited plans", async () => {
    mocks.request.mockResolvedValue(overview("BUSINESS")); render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume BUSINESS" });
    expect(screen.getByText("3 / Unlimited")).toBeDefined(); expect(screen.getByText("0 / Unlimited")).toBeDefined();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("uses the managed subscription for renewal state rather than arbitrary history", async () => {
    const data = overview("PRO"); data.managedSubscription = subscription({ cancelAtPeriodEnd: true });
    data.subscriptions = [subscription({ id: "old-subscription", billingStatus: "EXPIRED", currentPeriodStart: "2025-01-01T00:00:00.000Z", currentPeriodEnd: "2025-02-01T00:00:00.000Z" })];
    mocks.request.mockResolvedValue(data); render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume PRO" });
    expect(screen.getByText("Renewal cancelled")).toBeDefined();
    expect(screen.getByText(/subscription period ends Nov 1, 2026/)).toBeDefined();
    expect(screen.queryByText(/Feb 1, 2025/)).toBeNull();
  });

  it("does not imply an old subscription is still active", async () => {
    const data = overview(); data.subscriptions = [subscription({ billingStatus: "EXPIRED", cancelAtPeriodEnd: true })];
    mocks.request.mockResolvedValue(data); render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.queryByText("Renewal cancelled")).toBeNull();
    expect(screen.getByText(/included allowances/)).toBeDefined();
  });

  it("shows trial status and the real end date", async () => {
    const data = overview("PRO"); data.managedSubscription = subscription({ billingStatus: "TRIALING" });
    mocks.request.mockResolvedValue(data); render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume PRO" });
    expect(screen.getByText("Trial")).toBeDefined(); expect(screen.getByText("Trial ends Nov 1, 2026.")).toBeDefined();
  });

  it("surfaces past-due payment attention without upgrading the effective Free entitlement", async () => {
    const data = overview(); data.managedSubscription = subscription({ billingStatus: "PAST_DUE" });
    mocks.request.mockResolvedValue(data); render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.getByRole("alert").textContent).toMatch(/Payment needs attention/);
    expect(screen.queryByRole("heading", { name: "Kinlume PRO" })).toBeNull();
  });

  it.each(["PENDING", "REVIEW_REQUIRED", "RETRY_SAME_PLAN"] as const)("directs %s billing changes to authoritative subscription details", async (checkoutStatus) => {
    const data = overview(); data.checkoutStatus = checkoutStatus; data.checkoutPlanCode = "PRO";
    mocks.request.mockResolvedValue(data); render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.getByRole("status").textContent).toMatch(/billing update needs attention/);
  });

  it("does not label a configured live provider as test billing", async () => {
    const data = overview(); data.provider = "stripe-compatible";
    data.plans = data.plans.map((plan) => ({ ...plan, price: plan.available && plan.code !== "FREE" ? { amount: 99900, currency: "INR", interval: "month" } : null }));
    mocks.request.mockResolvedValue(data); render(<SettingsPlanPanel />);
    await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.queryByText(/Test mode/)).toBeNull();
  });

  it.each([
    null,
    { planCode: "PRO" },
    { ...overview(), usageRecords: [] },
    { ...overview(), limits: { ...PLAN_LIMITS.PRO } },
    { ...overview(), generatedAt: "not-a-date" },
  ])("rejects unverifiable billing without inventing current access: %j", async (payload) => {
    mocks.request.mockResolvedValue(payload); render(<SettingsPlanPanel />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be verified/);
    expect(screen.queryByRole("heading", { name: /Kinlume/ })).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows a real API failure and lets the member retry", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Billing is temporarily unavailable.", 503)).mockResolvedValueOnce(overview("PRO"));
    render(<SettingsPlanPanel />);
    expect((await screen.findByRole("alert")).textContent).toBe("Billing is temporarily unavailable.");
    fireEvent.click(screen.getByRole("button", { name: "Retry loading plan" }));
    await screen.findByRole("heading", { name: "Kinlume PRO" });
    expect(mocks.request).toHaveBeenCalledTimes(2); expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([401, 403, 404])("does not display plan data after access failure %s", async (status) => {
    mocks.request.mockRejectedValue(new NexusApiError("Billing access is unavailable.", status));
    render(<SettingsPlanPanel />);
    await screen.findByRole("alert");
    expect(screen.queryByRole("heading", { name: /Kinlume/ })).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("aborts its request on unmount and ignores a late response", async () => {
    const request = deferred<unknown>(); mocks.request.mockReturnValue(request.promise);
    const view = render(<SettingsPlanPanel />); const signal: unknown = mocks.request.mock.calls[0]?.[1]?.signal;
    if (!(signal instanceof AbortSignal)) throw new Error("The billing request must have an abort signal.");
    expect(signal.aborted).toBe(false); view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => request.resolve(overview("PRO")));
    expect(screen.queryByRole("heading", { name: "Kinlume PRO" })).toBeNull();
  });

  it("requests fresh billing when the Plan section is revisited", async () => {
    mocks.request.mockResolvedValueOnce(overview()).mockResolvedValueOnce(overview("PRO"));
    const view = render(<SettingsPlanPanel />); await screen.findByRole("heading", { name: "Kinlume FREE" });
    view.unmount(); render(<SettingsPlanPanel />); await screen.findByRole("heading", { name: "Kinlume PRO" });
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
  });
});
