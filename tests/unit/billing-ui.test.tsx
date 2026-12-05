// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PLAN_LIMITS, type ProductPlan } from "@/domain/plans/limits";
import { getRegionalPlanPrice, type PricingCurrency } from "@/domain/plans/pricing";
import { PRICING_STORAGE_KEY } from "@/lib/ui/pricing-region";

const mock = vi.hoisted(() => ({ request: vi.fn(), search: new URLSearchParams(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => mock.search, useRouter: () => ({ replace: mock.replace, refresh: mock.refresh }) }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mock.request }));
import { NexusApiError } from "@/components/nexus/api-client";
import { BillingExperience, formatBillingPrice } from "@/components/nexus/billing-experience";
import { MarketingPage } from "@/components/nexus/marketing-page";

const generatedAt = "2050-10-01T12:00:00.000Z";
const zeroBonuses = { DAILY_DISCOVERY: 0, AI_QUERY: 0, ADVANCED_SEARCH: 0, HUMAN_COMPILER: 0, OPPORTUNITY_FEATURE: 0 };
function subscription(cancelled = false) {
  return { id: "sub1", provider: "mock", billingStatus: "ACTIVE", cancelAtPeriodEnd: cancelled, createdAt: "2050-10-01T00:00:00.000Z", currentPeriodStart: "2050-10-01T00:00:00.000Z", currentPeriodEnd: "2050-11-01T00:00:00.000Z", plan: { code: "PRO", name: "Pro" } };
}
function overview(planCode: ProductPlan = "FREE") {
  return {
    generatedAt, provider: "mock", planCode, canManage: false, canCancel: false, managedSubscription: null, checkoutStatus: "AVAILABLE", checkoutPlanCode: null,
    limits: { ...PLAN_LIMITS[planCode] }, baseLimits: { ...PLAN_LIMITS[planCode] }, referralBonuses: { ...zeroBonuses }, subscriptions: [],
    usageRecords: Object.keys(zeroBonuses).map((type) => ({ type, quantity: type === "DAILY_DISCOVERY" ? 2 : 0, windowStart: "2050-10-01T00:00:00.000Z", windowEnd: type === "DAILY_DISCOVERY" ? "2050-10-02T00:00:00.000Z" : "2050-11-01T00:00:00.000Z" })),
    plans: (["FREE", "PRO", "ELITE", "BUSINESS"] as const).map((code) => ({ code, name: code[0] + code.slice(1).toLowerCase(), limits: PLAN_LIMITS[code], available: true, launchStatus: "AVAILABLE", price: code === "FREE" ? null : getRegionalPlanPrice(code, "USD") })),
  };
}
function paidOverview(cancelled = false) { const current = subscription(cancelled); return { ...overview("PRO"), managedSubscription: current, subscriptions: [current], canCancel: !cancelled }; }
function regionalOverview(currency: PricingCurrency) {
  return { ...overview(), plans: overview().plans.map((row) => ({ ...row, price: row.code === "FREE" ? null : getRegionalPlanPrice(row.code, currency) })) };
}
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; }); return { promise, resolve, reject }; }
function checkoutResult() { return { id: "checkout-1", provider: "mock", expiresAt: 2_548_248_000, status: "complete", checkoutUrl: `${window.location.origin}/billing?billing=success&mock_checkout=pro`, subscription: { id: "sub1" } }; }
async function review() { fireEvent.click(await screen.findByRole("button", { name: "Try Pro" })); return screen.getByRole("dialog", { name: "Review Pro plan" }); }
async function cancelDialog() { fireEvent.click(await screen.findByRole("button", { name: "Cancel renewal" })); return screen.getByRole("dialog", { name: "Cancel renewal?" }); }

beforeEach(() => { vi.clearAllMocks(); localStorage.setItem(PRICING_STORAGE_KEY, "USD"); mock.search = new URLSearchParams(); mock.request.mockResolvedValue(overview()); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("billing interface", () => {
  it("shows a compact overview, real entitlement and transparent demo billing", async () => {
    render(<BillingExperience />);
    await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.getByText(/Test mode — no payment is collected/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Plans & billing." })).toBeTruthy();
    for (const [label, key] of [["Overview", "overview"], ["Compare plans", "compare"], ["Usage", "usage"], ["Subscription", "subscription"]]) {
      expect(within(screen.getByRole("navigation", { name: "Billing sections" })).getByRole("link", { name: label }).getAttribute("href")).toContain(`tab=${key}`);
    }
    expect(screen.queryByRole("button", { name: "Try Pro" })).toBeNull();
    expect(screen.getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
  });
  it("a success URL alone never changes the displayed entitlement", async () => {
    mock.search = new URLSearchParams("billing=success");
    render(<BillingExperience />);
    await screen.findByRole("heading", { name: "Kinlume FREE" });
    expect(screen.queryByRole("heading", { name: "Kinlume PRO" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Kinlume PRO" })).toBeNull();
  });
  it("submits the selected plan and shows checkout failures with an enabled retry button", async () => {
    mock.search = new URLSearchParams("tab=compare");
    mock.request.mockImplementation(async (path: string) => {
      if (path === "/api/billing/checkout") throw new NexusApiError("Billing is unavailable", 503);
      return overview();
    });
    render(<BillingExperience />);
    const dialog = await review();
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/checkout")).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    await screen.findByRole("alert");
    expect(mock.request).toHaveBeenCalledWith("/api/billing/checkout", expect.objectContaining({ method: "POST", body: '{"planCode":"PRO"}' }));
    expect(screen.getByText("Billing is unavailable")).toBeTruthy();
  });
  it("requires confirmation before scheduling cancellation and refreshes the result", async () => {
    let cancelled = false;
    mock.search = new URLSearchParams("tab=subscription");
    mock.request.mockImplementation(async (path: string) => {
      if (path === "/api/billing/cancel") { cancelled = true; return { subscriptionId: "sub1", cancelAtPeriodEnd: true, currentPeriodEnd: subscription().currentPeriodEnd }; }
      return paidOverview(cancelled);
    });
    render(<BillingExperience />);
    const dialog = await cancelDialog(); fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
    expect(mock.request).not.toHaveBeenCalledWith("/api/billing/cancel", expect.anything());
    expect(dialog.isConnected).toBe(false);
    const confirmed = await cancelDialog(); fireEvent.click(within(confirmed).getByRole("button", { name: "Cancel renewal" }));
    await waitFor(() => expect(screen.getByText("Renewal cancelled")).toBeTruthy());
    expect(mock.request).toHaveBeenCalledWith("/api/billing/cancel", expect.objectContaining({ method: "POST" }));
    expect(screen.queryByRole("button", { name: "Cancel renewal" })).toBeNull();
  });
  it("formats both fractional and zero-decimal Stripe currencies", () => {
    expect(formatBillingPrice({ amount: 99900, currency: "INR", interval: "month" })).toContain("999.00");
    expect(formatBillingPrice({ amount: 1200, currency: "JPY", interval: "month" })).toContain("1,200");
    expect(formatBillingPrice({ amount: 1200, currency: "USD", interval: "month" })).toBe("$12.00");
  });
  it("offers Business with real allowances and explicit single-account scope", async () => {
    mock.search = new URLSearchParams("tab=compare");
    render(<BillingExperience />);
    const heading = await screen.findByRole("heading", { name: "Business" });
    const card = heading.closest("article");
    expect(card?.textContent).toContain("Business covers one account");
    expect(card?.textContent).toContain("organization administration are not included");
    fireEvent.click(within(card!).getByRole("button", { name: "Try Business" }));
    const dialog = screen.getByRole("dialog", { name: "Review Business plan" });
    expect(dialog.textContent).toContain("Business covers one account");
    expect(within(dialog).getAllByText("Unlimited")).toHaveLength(5);
  });

  it("uses stored usage quantities and server entitlement limits", async () => {
    mock.search = new URLSearchParams("tab=usage"); const data = overview(); data.limits.DAILY_DISCOVERY = 10; data.referralBonuses.DAILY_DISCOVERY = 5; mock.request.mockResolvedValue(data);
    render(<BillingExperience />); const progress = await screen.findByRole("progressbar", { name: "Daily discoveries used" });
    expect(progress.getAttribute("value")).toBe("2"); expect(progress.getAttribute("max")).toBe("10");
    expect(screen.queryByRole("button", { name: "Try Pro" })).toBeNull();
  });

  it("activates Business only after the refreshed durable subscription confirms it", async () => {
    mock.search = new URLSearchParams("tab=compare"); let changed = false;
    const current = { ...subscription(), plan: { code: "BUSINESS", name: "Business" } };
    mock.request.mockImplementation(async (path: string) => {
      if (path === "/api/billing/checkout") { changed = true; return checkoutResult(); }
      return changed ? { ...overview("BUSINESS"), managedSubscription: current, subscriptions: [current], canCancel: true } : overview();
    });
    render(<BillingExperience />); fireEvent.click(await screen.findByRole("button", { name: "Try Business" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Review Business plan" })).getByRole("button", { name: "Activate test plan" }));
    await screen.findByRole("heading", { name: "Kinlume BUSINESS" });
    expect(mock.request).toHaveBeenCalledWith("/api/billing/checkout", expect.objectContaining({ body: '{"planCode":"BUSINESS"}' }));
    expect(screen.getByRole("status").textContent).toContain("No money was charged");
  });

  it("resumes a reserved Business checkout without offering another plan", async () => {
    mock.search = new URLSearchParams("tab=compare"); mock.request.mockResolvedValue({ ...overview(), checkoutStatus: "RETRY_SAME_PLAN", checkoutPlanCode: "BUSINESS" });
    render(<BillingExperience />); fireEvent.click(await screen.findByRole("button", { name: "Resume Business checkout" }));
    expect(screen.getByRole("dialog", { name: "Review Business plan" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Try Pro" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("explains Razorpay's finite recurring term and manual return without inventing a portal", async () => {
    mock.search = new URLSearchParams("tab=compare");
    mock.request.mockResolvedValue({ ...overview(), provider: "razorpay", subscriptionCycles: 120, plans: overview().plans.map((plan) => ({ ...plan, price: plan.code === "FREE" ? null : { amount: 99900, currency: "INR", interval: "month" } })) });
    render(<BillingExperience />); fireEvent.click(await screen.findByRole("button", { name: "Choose Business" }));
    const dialog = screen.getByRole("dialog", { name: "Review Business plan" });
    expect(dialog.textContent).toContain("up to 120 billing cycles");
    expect(dialog.textContent).toContain("After paying in Razorpay, return to Plans & billing and select Refresh plan");
    expect(dialog.textContent).toContain("999.00");
    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
  });

  it("cancels an existing Razorpay Business subscription without exposing an unsupported portal", async () => {
    mock.search = new URLSearchParams("tab=subscription"); let cancelled = false;
    mock.request.mockImplementation(async (path: string) => {
      if (path === "/api/billing/cancel") { cancelled = true; return { subscriptionId: "sub1", cancelAtPeriodEnd: true, currentPeriodEnd: subscription().currentPeriodEnd }; }
      const current = { ...subscription(cancelled), provider: "razorpay", plan: { code: "BUSINESS", name: "Business" } };
      return { ...overview("BUSINESS"), provider: "razorpay", subscriptionCycles: 120, checkoutStatus: "MANAGE_SUBSCRIPTION", managedSubscription: current, subscriptions: [current], canCancel: !cancelled, plans: overview().plans.map((plan) => ({ ...plan, price: plan.code === "FREE" ? null : { amount: 99900, currency: "INR", interval: "month" } })) };
    });
    render(<BillingExperience />); const dialog = await cancelDialog();
    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
    expect(screen.getByText(/There is no self-service billing portal in this integration/)).toBeTruthy();
    expect(dialog.textContent).toContain("Business access continues");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel renewal" }));
    await screen.findByText("Renewal cancelled", { exact: true });
    expect(screen.getByRole("heading", { name: "Kinlume BUSINESS" })).toBeTruthy();
  });

  it.each([null, {}, { ...overview(), limits: { DAILY_DISCOVERY: -1 } }, { ...overview(), provider: "unknown" }])("fails closed on malformed billing payload %j", async (payload) => {
    mock.request.mockResolvedValue(payload); render(<BillingExperience />);
    await screen.findByRole("alert"); expect(screen.queryByRole("heading", { name: "Kinlume FREE" })).toBeNull(); expect(screen.queryByRole("button", { name: "Try Pro" })).toBeNull();
  });

  it("allows retry after an initial load failure without inventing a plan", async () => {
    mock.request.mockRejectedValueOnce(new Error("internal provider credential")); render(<BillingExperience />); await screen.findByRole("alert");
    expect(screen.queryByText(/internal provider credential/)).toBeNull(); expect(screen.queryByRole("heading", { name: "Kinlume FREE" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Retry/ })); await screen.findByRole("heading", { name: "Kinlume FREE" });
  });

  it("prevents same-tick duplicate checkout, locks the review and aborts it on unmount", async () => {
    mock.search = new URLSearchParams("tab=compare"); const pending = deferred<unknown>();
    mock.request.mockImplementation((path: string) => path === "/api/billing/checkout" ? pending.promise : Promise.resolve(overview()));
    const mounted = render(<BillingExperience />); const dialog = await review(); const button = within(dialog).getByRole("button", { name: "Activate test plan" });
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/checkout")).toHaveLength(1);
    const options = mock.request.mock.calls.find(([path]) => path === "/api/billing/checkout")![1] as RequestInit; expect(options.signal?.aborted).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" }); expect(screen.getByRole("dialog")).toBeTruthy(); mounted.unmount(); expect(options.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ checkoutUrl: "javascript:alert(1)" })); expect(mock.replace).not.toHaveBeenCalled();
  });

  it("confirms a mock upgrade against a fresh durable plan before reporting success", async () => {
    mock.search = new URLSearchParams("tab=compare"); let changed = false;
    mock.request.mockImplementation(async (path: string) => { if (path === "/api/billing/checkout") { changed = true; return checkoutResult(); } return changed ? paidOverview() : overview(); });
    render(<BillingExperience />); const dialog = await review(); fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    await screen.findByRole("heading", { name: "Kinlume PRO" }); expect(screen.getByRole("status").textContent).toContain("No money was charged");
    expect(screen.queryByRole("dialog")).toBeNull(); expect(mock.replace).toHaveBeenCalledWith("/billing?tab=overview", { scroll: false });
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing?currency=USD")).toHaveLength(2);
  });

  it("does not claim an upgrade when the refreshed account does not confirm the selected plan", async () => {
    mock.search = new URLSearchParams("tab=compare"); mock.request.mockImplementation(async (path: string) => path === "/api/billing/checkout" ? checkoutResult() : overview());
    render(<BillingExperience />); const dialog = await review(); fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    await screen.findByRole("alert"); expect(screen.queryByRole("heading", { name: "Kinlume PRO" })).toBeNull(); expect(mock.replace).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Try Pro" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(["PENDING", "REVIEW_REQUIRED"])("blocks fresh purchases while the server reports %s", async (checkoutStatus) => {
    mock.search = new URLSearchParams("tab=compare"); mock.request.mockResolvedValue({ ...overview(), checkoutStatus }); render(<BillingExperience />);
    const pro = await screen.findByRole("button", { name: "Try Pro" }); expect((pro as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Try Elite" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(pro); expect(screen.queryByRole("dialog")).toBeNull(); expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/checkout")).toHaveLength(0);
  });

  it("only resumes the previously reserved plan instead of opening a second checkout", async () => {
    mock.search = new URLSearchParams("tab=compare"); mock.request.mockResolvedValue({ ...overview(), checkoutStatus: "RETRY_SAME_PLAN", checkoutPlanCode: "PRO" }); render(<BillingExperience />);
    const resume = await screen.findByRole("button", { name: "Resume Pro checkout" }); expect((resume as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Try Elite" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(resume); expect(screen.getByRole("dialog", { name: "Review Pro plan" })).toBeTruthy();
  });

  it("routes an existing live subscription to management instead of creating another checkout", async () => {
    mock.search = new URLSearchParams("tab=compare"); const existing = paidOverview(); existing.managedSubscription.provider = "stripe-compatible";
    const live = { ...existing, provider: "stripe-compatible", canManage: true, checkoutStatus: "MANAGE_SUBSCRIPTION", plans: existing.plans.map((plan) => ({ ...plan, price: plan.code !== "FREE" ? { amount: 1200, currency: "USD", interval: "month" } : null })) };
    mock.request.mockImplementation(async (path: string) => path === "/api/billing/portal" ? { portalUrl: "javascript:alert(1)" } : live); render(<BillingExperience />);
    const heading = await screen.findByRole("heading", { name: "Elite" }); const card = heading.closest("article")!;
    fireEvent.click(within(card).getByRole("button", { name: "Change in billing portal" })); await screen.findByRole("alert");
    expect(mock.request).toHaveBeenCalledWith("/api/billing/portal", expect.objectContaining({ method: "POST" }));
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/checkout")).toHaveLength(0); expect(mock.replace).not.toHaveBeenCalled();
  });

  it("does not hide an unpaid subscription behind the Free entitlement or promise paid access after cancellation", async () => {
    mock.search = new URLSearchParams("tab=subscription"); const data = paidOverview(); data.managedSubscription.billingStatus = "PAST_DUE";
    mock.request.mockResolvedValue({ ...data, planCode: "FREE", limits: PLAN_LIMITS.FREE, baseLimits: PLAN_LIMITS.FREE }); render(<BillingExperience />);
    await screen.findByRole("heading", { name: "Kinlume FREE" }); expect(screen.getByRole("alert").textContent).toContain("Payment needs attention");
    const dialog = await cancelDialog(); expect(dialog.textContent).toContain("cancellation does not restore paid access"); expect(dialog.textContent).not.toContain("access continues until");
  });

  it("aborts an unmounted initial read and ignores its late payload", async () => {
    const pending = deferred<unknown>(); mock.request.mockReturnValue(pending.promise); const mounted = render(<BillingExperience />);
    await waitFor(() => expect(mock.request).toHaveBeenCalledOnce());
    const options = mock.request.mock.calls[0]![1] as RequestInit; mounted.unmount(); expect(options.signal?.aborted).toBe(true);
    await act(async () => pending.resolve(overview())); expect(screen.queryByRole("heading", { name: "Kinlume FREE" })).toBeNull();
  });

  it("does not begin the queued initial read after immediate unmount", async () => {
    const mounted = render(<BillingExperience />); mounted.unmount(); await act(async () => { await Promise.resolve(); });
    expect(mock.request).not.toHaveBeenCalled();
  });

  it("requires a fresh review after a refresh changes a plan's price", async () => {
    mock.search = new URLSearchParams("tab=compare");
    const live = (amount: number) => ({ ...overview(), provider: "stripe-compatible", plans: overview().plans.map((plan) => ({ ...plan, price: plan.code !== "FREE" ? { amount, currency: "USD", interval: "month" } : null })) });
    mock.request.mockResolvedValueOnce(live(1200)).mockResolvedValue(live(2100)); render(<BillingExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose Pro" })); let dialog = screen.getByRole("dialog", { name: "Review Pro plan" }); expect(dialog.textContent).toContain("$12.00");
    fireEvent.click(screen.getByRole("button", { name: "Refresh plan" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Choose Pro" })); dialog = screen.getByRole("dialog", { name: "Review Pro plan" });
    expect(dialog.textContent).toContain("$21.00"); expect(dialog.textContent).not.toContain("$12.00"); expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/checkout")).toHaveLength(0);
  });

  it("closes checkout review when a refresh makes that plan unavailable", async () => {
    mock.search = new URLSearchParams("tab=compare"); const unavailable = overview(); unavailable.plans[1]!.available = false; unavailable.plans[1]!.launchStatus = "UNAVAILABLE";
    mock.request.mockResolvedValueOnce(overview()).mockResolvedValue(unavailable); render(<BillingExperience />); await review();
    fireEvent.click(screen.getByRole("button", { name: "Refresh plan" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((screen.getByRole("button", { name: "Temporarily unavailable" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Activate test plan" })).toBeNull();
  });

  it("requires another cancellation review when the managed subscription changes", async () => {
    mock.search = new URLSearchParams("tab=subscription"); const next = paidOverview(); next.managedSubscription.id = "sub2"; next.managedSubscription.plan = { code: "ELITE", name: "Elite" };
    mock.request.mockResolvedValueOnce(paidOverview()).mockResolvedValue({ ...next, planCode: "ELITE", limits: PLAN_LIMITS.ELITE, baseLimits: PLAN_LIMITS.ELITE });
    render(<BillingExperience />); await cancelDialog(); fireEvent.click(screen.getByRole("button", { name: "Refresh plan" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); await screen.findByRole("heading", { name: "Kinlume ELITE" });
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/cancel")).toHaveLength(0);
    const dialog = await cancelDialog(); expect(dialog.textContent).toContain("Elite access"); expect(dialog.textContent).not.toContain("Pro access");
  });

  it("clears a previous plan-success notice when a later refresh loses account access", async () => {
    mock.search = new URLSearchParams("tab=compare"); let reads = 0;
    mock.request.mockImplementation(async (path: string) => {
      if (path === "/api/billing/checkout") return checkoutResult();
      reads += 1; if (reads === 1) return overview(); if (reads === 2) return paidOverview(); throw new NexusApiError("Session expired", 401);
    });
    render(<BillingExperience />); const dialog = await review(); fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    await screen.findByText(/Kinlume PRO is active in test mode/); fireEvent.click(screen.getByRole("button", { name: "Refresh plan" }));
    await screen.findByRole("alert"); expect(screen.queryByText(/Kinlume PRO is active in test mode/)).toBeNull(); expect(screen.queryByRole("heading", { name: "Kinlume PRO" })).toBeNull();
  });

  it("bounds return-page refreshes without overlapping a pending initial read", async () => {
    vi.useFakeTimers(); mock.search = new URLSearchParams("billing=success"); const pending = deferred<unknown>(); mock.request.mockReturnValueOnce(pending.promise);
    const mounted = render(<BillingExperience />); await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(mock.request).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(overview())); await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mock.request).toHaveBeenCalledTimes(6); mounted.unmount(); await act(async () => { await vi.advanceTimersByTimeAsync(30_000); }); expect(mock.request).toHaveBeenCalledTimes(6);
  });

  it("does not leak an unexpected internal mutation error", async () => {
    mock.search = new URLSearchParams("tab=compare"); mock.request.mockImplementation(async (path: string) => { if (path === "/api/billing/checkout") throw new Error("private processor credentials"); return overview(); });
    render(<BillingExperience />); const dialog = await review(); fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    await screen.findByRole("alert"); expect(screen.queryByText(/private processor credentials/)).toBeNull();
  });

  it.each([{}, { checkoutUrl: "javascript:alert(1)" }, { checkoutUrl: "https://attacker.example/checkout" }, { checkoutUrl: "/settings" }])("does not navigate an invalid checkout response %j", async (payload) => {
    mock.search = new URLSearchParams("tab=compare"); mock.request.mockImplementation(async (path: string) => path === "/api/billing/checkout" ? payload : overview());
    render(<BillingExperience />); const dialog = await review(); fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    await screen.findByRole("alert"); expect(mock.replace).not.toHaveBeenCalled();
  });

  it.each([{}, { cancelAtPeriodEnd: false }, { subscriptionId: "someone-else", cancelAtPeriodEnd: true, currentPeriodEnd: subscription().currentPeriodEnd }])("never confirms an invalid cancellation response %j", async (payload) => {
    mock.search = new URLSearchParams("tab=subscription"); mock.request.mockImplementation(async (path: string) => path === "/api/billing/cancel" ? payload : paidOverview());
    render(<BillingExperience />); const dialog = await cancelDialog(); fireEvent.click(within(dialog).getByRole("button", { name: "Cancel renewal" }));
    await screen.findByRole("alert"); expect(screen.queryByText("Renewal cancelled", { exact: true })).toBeNull(); expect(screen.queryByText(/Invalid Date/)).toBeNull();
  });

  it.each([401, 403, 404])("clears previously visible private billing details after an action returns %i", async (status) => {
    mock.search = new URLSearchParams("tab=subscription"); mock.request.mockImplementation(async (path: string) => { if (path === "/api/billing/cancel") throw new NexusApiError("Access unavailable", status); return paidOverview(); });
    render(<BillingExperience />); const dialog = await cancelDialog(); fireEvent.click(within(dialog).getByRole("button", { name: "Cancel renewal" }));
    await screen.findByRole("alert"); expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByRole("button", { name: "Cancel renewal" })).toBeNull();
    expect(screen.queryByText(/sub1/)).toBeNull();
  });
});

describe("regional billing pricing", () => {
  it("loads saved India prices and confirms the currency in the review without changing checkout parameters", async () => {
    localStorage.setItem(PRICING_STORAGE_KEY, "INR");
    mock.search = new URLSearchParams("tab=compare");
    mock.request.mockImplementation(async (path: string) => path === "/api/billing/checkout" ? Promise.reject(new NexusApiError("Checkout not available", 503)) : regionalOverview("INR"));
    render(<BillingExperience />);
    expect(await screen.findByText("₹299.00")).toBeTruthy();
    expect(mock.request).toHaveBeenCalledWith("/api/billing?currency=INR", expect.anything());
    const dialog = await review();
    expect(within(dialog).getByText("INR per month, before applicable taxes")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    await screen.findByRole("alert");
    expect(mock.request).toHaveBeenCalledWith("/api/billing/checkout", expect.objectContaining({ body: '{"planCode":"PRO"}' }));
  });

  it("clears a reviewed plan and disables stale prices while a new region request is pending", async () => {
    mock.search = new URLSearchParams("tab=compare");
    const rupees = deferred<unknown>();
    mock.request.mockImplementation((path: string) => path.endsWith("INR") ? rupees.promise : Promise.resolve(regionalOverview("USD")));
    render(<BillingExperience />);
    await review();
    act(() => {
      localStorage.setItem(PRICING_STORAGE_KEY, "INR");
      window.dispatchEvent(new StorageEvent("storage", { key: PRICING_STORAGE_KEY, newValue: "INR" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByRole("button", { name: "Try Pro" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("$9.00")).toBeNull();
    expect(screen.getAllByText("Updating price…")).toHaveLength(3);
    await act(async () => { rupees.resolve(regionalOverview("INR")); });
    expect(screen.getByText("₹299.00")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByRole("button", { name: "Try Pro" }) as HTMLButtonElement).disabled).toBe(false);
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/checkout")).toHaveLength(0);
  });

  it("does not interrupt a submitted checkout when another tab changes the pricing region", async () => {
    mock.search = new URLSearchParams("tab=compare");
    const checkout = deferred<unknown>();
    let changed = false;
    mock.request.mockImplementation((path: string) => {
      if (path === "/api/billing/checkout") return checkout.promise;
      const data = path.endsWith("INR") ? regionalOverview("INR") : regionalOverview("USD");
      return Promise.resolve(changed ? { ...paidOverview(), plans: data.plans } : data);
    });
    render(<BillingExperience />);
    const dialog = await review();
    fireEvent.click(within(dialog).getByRole("button", { name: "Activate test plan" }));
    const signal = (mock.request.mock.calls.find(([path]) => path === "/api/billing/checkout")![1] as RequestInit).signal;
    act(() => {
      localStorage.setItem(PRICING_STORAGE_KEY, "INR");
      window.dispatchEvent(new StorageEvent("storage", { key: PRICING_STORAGE_KEY, newValue: "INR" }));
    });
    expect(signal?.aborted).toBe(false);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing?currency=INR")).toHaveLength(0);
    await act(async () => { changed = true; checkout.resolve(checkoutResult()); });
    await waitFor(() => expect(mock.request).toHaveBeenCalledWith("/api/billing?currency=INR", expect.anything()));
    expect(signal?.aborted).toBe(false);
    expect(screen.getByRole("heading", { name: "Kinlume PRO" })).toBeTruthy();
    expect(screen.getByText("₹299.00")).toBeTruthy();
    expect(mock.request.mock.calls.filter(([path]) => path === "/api/billing/checkout")).toHaveLength(1);
  });

  it("explains and reviews the actual live currency when the selected currency is unavailable", async () => {
    localStorage.setItem(PRICING_STORAGE_KEY, "INR");
    mock.search = new URLSearchParams("tab=compare");
    mock.request.mockResolvedValue({ ...regionalOverview("USD"), provider: "stripe-compatible" });
    render(<BillingExperience />);
    expect(await screen.findByText(/Checkout is billed in USD/)).toBeTruthy();
    expect(screen.queryByText("₹299.00")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose Pro" }));
    const dialog = screen.getByRole("dialog", { name: "Review Pro plan" });
    expect(within(dialog).getByText("USD per month, before applicable taxes")).toBeTruthy();
    expect(within(dialog).getByText(/9\.00/)).toBeTruthy();
    expect(screen.queryByText(/Test mode/)).toBeNull();
  });
});

describe("public pricing", () => {
  function card(name: string) {
    const article = screen.getByRole("heading", { name, level: 3 }).closest("article");
    if (!article) throw new Error(`Missing ${name} plan card`);
    return within(article);
  }
  it("shows accessible plan headings and truthful signup actions before catalog loads", () => {
    mock.request.mockReturnValue(new Promise(() => {}));
    render(<MarketingPage />);
    expect(screen.getByRole("heading", { name: "Choose the room you need to grow." })).toBeTruthy();
    for (const name of ["Free", "Pro", "Elite", "Business"]) expect(screen.getByRole("heading", { name, level: 3 })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start with Free" }).getAttribute("href")).toBe("/signup");
    for (const name of ["Pro", "Elite", "Business"]) {
      expect(card(name).getByText("Price unavailable")).toBeTruthy();
      expect(card(name).getByRole("link", { name: `Start free to explore ${name}` }).getAttribute("href")).toBe("/signup");
      expect(card(name).getByText(/Upgrade in Billing after joining/)).toBeTruthy();
    }
    expect(card("Business").getByText("Single account")).toBeTruthy();
    expect(card("Business").queryByRole("button")).toBeNull();
  });
  it("displays the provider price when loaded and never invents a paid amount after failure", async () => {
    mock.request.mockResolvedValueOnce({ provider: "stripe-compatible", plans: [
      { code: "FREE", name: "Free", limits: PLAN_LIMITS.FREE, price: null, available: true, launchStatus: "AVAILABLE" },
      { code: "PRO", name: "Pro", limits: PLAN_LIMITS.PRO, price: { amount: 1375, currency: "EUR", interval: "month" }, available: true, launchStatus: "AVAILABLE" },
      { code: "ELITE", name: "Elite", limits: PLAN_LIMITS.ELITE, price: null, available: false, launchStatus: "UNAVAILABLE" },
      { code: "BUSINESS", name: "Business", limits: PLAN_LIMITS.BUSINESS, price: { amount: 10000, currency: "EUR", interval: "month" }, available: true, launchStatus: "AVAILABLE" },
    ] });
    render(<MarketingPage />);
    await screen.findByText(/€13\.75/);
    expect(card("Pro").getByRole("link", { name: "Start free to explore Pro" }).getAttribute("href")).toBe("/signup");
    expect(card("Elite").getByText("Price unavailable")).toBeTruthy();
    expect(card("Business").getByRole("link", { name: "Start free to explore Business" })).toBeTruthy();
  });
  it("keeps safe pricing and signup options when the catalog request fails", async () => {
    mock.request.mockRejectedValueOnce(new Error("private provider failure"));
    render(<MarketingPage />);
    await screen.findByText(/Live pricing is unavailable/);
    expect(screen.getByRole("link", { name: "Start with Free" })).toBeTruthy();
    for (const name of ["Pro", "Elite", "Business"]) expect(card(name).getByText("Price unavailable")).toBeTruthy();
    expect(card("Business").getByRole("link", { name: "Start free to explore Business" })).toBeTruthy();
    expect(screen.queryByText(/private provider failure/)).toBeNull();
  });
  it("keeps missing legacy mock prices unavailable with an explicit test-mode notice", async () => {
    mock.request.mockResolvedValueOnce({ provider: "mock", plans: (["FREE", "PRO", "ELITE", "BUSINESS"] as const).map((code) => ({
      code, name: code[0] + code.slice(1).toLowerCase(), limits: PLAN_LIMITS[code], price: null,
      available: true, launchStatus: "AVAILABLE",
    })) });
    render(<MarketingPage />);
    await waitFor(() => expect(card("Pro").getByText("Price unavailable")).toBeTruthy());
    expect(card("Elite").getByText("Price unavailable")).toBeTruthy();
    expect(card("Pro").getByRole("link", { name: "Start free to explore Pro" }).getAttribute("href")).toBe("/signup");
    expect(card("Business").getByText("Price unavailable")).toBeTruthy();
    expect(card("Business").getByRole("link", { name: "Start free to explore Business" })).toBeTruthy();
  });
});
