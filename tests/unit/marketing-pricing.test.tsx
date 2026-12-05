// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_LIMITS } from "@/domain/plans/limits";
import { getRegionalPlanPrice, type PricingCurrency } from "@/domain/plans/pricing";
import { PRICING_STORAGE_KEY } from "@/lib/ui/pricing-region";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
vi.mock("@/components/nexus/api-client", () => ({ apiRequest: mocks.request }));
import { MarketingPricing, parsePublicPlanCatalog } from "@/components/nexus/marketing-pricing";

function catalog(provider: "mock" | "stripe-compatible" | "razorpay" = "mock") {
  return {
    provider,
    plans: (["FREE", "PRO", "ELITE", "BUSINESS"] as const).map((code) => ({
      code, name: code[0] + code.slice(1).toLowerCase(), limits: { ...PLAN_LIMITS[code] },
      available: true, launchStatus: "AVAILABLE",
      price: code === "FREE" ? null : provider === "mock" ? getRegionalPlanPrice(code, "USD") : { amount: code === "PRO" ? 1900 : code === "ELITE" ? 3900 : 7900, currency: "USD", interval: "month" },
    })),
  };
}

function plan(name: string) {
  return within(screen.getByRole("heading", { level: 3, name }).closest("article")!);
}

function regionalCatalog(currency: PricingCurrency) {
  return { ...catalog(), plans: catalog().plans.map((row) => ({ ...row, price: row.code === "FREE" ? null : getRegionalPlanPrice(row.code, currency) })) };
}

beforeEach(() => { mocks.request.mockReset(); localStorage.setItem(PRICING_STORAGE_KEY, "USD"); });
afterEach(cleanup);

describe("public catalog validation", () => {
  it.each(["mock", "stripe-compatible", "razorpay"] as const)("accepts the supported %s catalog", (provider) => {
    expect(parsePublicPlanCatalog(catalog(provider))).not.toBeNull();
  });

  it.each([
    ["missing plans", { provider: "mock", plans: [] }],
    ["unknown provider", { ...catalog(), provider: "other" }],
    ["duplicate plans", { ...catalog(), plans: [catalog().plans[0], catalog().plans[0], ...catalog().plans.slice(2)] }],
    ["missing live prices", { ...catalog(), provider: "stripe-compatible", plans: catalog().plans.map((row) => ({ ...row, price: null })) }],
    ["missing limits", { ...catalog(), plans: catalog().plans.map((row) => ({ ...row, limits: {} })) }],
    ["negative allowances", { ...catalog(), plans: catalog().plans.map((row) => ({ ...row, limits: { ...row.limits, AI_QUERY: -1 } })) }],
    ["unsafe allowances", { ...catalog(), plans: catalog().plans.map((row) => ({ ...row, limits: { ...row.limits, AI_QUERY: Number.MAX_SAFE_INTEGER + 1 } })) }],
    ["false availability", { ...catalog(), plans: catalog().plans.map((row) => ({ ...row, launchStatus: "UNAVAILABLE" })) }],
    ["invalid currency", { ...catalog("stripe-compatible"), plans: catalog("stripe-compatible").plans.map((row) => ({ ...row, price: row.price ? { ...row.price, currency: "bad-currency" } : null })) }],
  ])("rejects %s", (_name, value) => {
    expect(parsePublicPlanCatalog(value)).toBeNull();
  });
});

it("keeps Free useful while loading and never invents paid prices", () => {
  mocks.request.mockReturnValue(new Promise(() => {}));
  render(<MarketingPricing />);
  expect(screen.getByRole("status")).toHaveTextContent("Checking current plan prices");
  expect(plan("Free").getByRole("link", { name: "Start with Free" })).toHaveAttribute("href", "/signup");
  expect(plan("Pro").getByText("Price unavailable")).toBeVisible();
  expect(plan("Elite").getByText("Price unavailable")).toBeVisible();
});

it("shows numeric regional catalog prices and a truthful test-mode notice", async () => {
  mocks.request.mockResolvedValue(catalog());
  render(<MarketingPricing />);
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  expect(plan("Pro").getByText("$9.00")).toBeVisible();
  expect(plan("Elite").getByText("$19.00")).toBeVisible();
  expect(screen.getByText(/Test mode — no payment is collected/)).toBeVisible();
  expect(plan("Pro").getByText("USD / month")).toBeVisible();
  expect(plan("Pro").getByRole("link", { name: "Start free to explore Pro" })).toHaveAttribute("href", "/signup");
  expect(plan("Pro").getByRole("link", { name: "Already a member? Log in" })).toHaveAttribute("href", "/login");
  expect(plan("Business").getByText("$49.00")).toBeVisible();
  expect(plan("Business").getByText(/No shared workspaces, employee seats/)).toBeVisible();
  expect(plan("Business").getByRole("link", { name: "Start free to explore Business" })).toHaveAttribute("href", "/signup");
  expect(plan("Business").queryByRole("button")).not.toBeInTheDocument();
  expect(plan("Business").getByText("Unlimited discoveries / day")).toBeVisible();
});

it("renders provider-confirmed prices and actual returned allowances", async () => {
  const data = catalog("stripe-compatible");
  const pro = data.plans.find((row) => row.code === "PRO");
  if (!pro) throw new Error("Missing Pro fixture");
  pro.limits.AI_QUERY = 225;
  mocks.request.mockResolvedValue(data);
  render(<MarketingPricing />);
  expect(await screen.findByText("$19.00")).toBeVisible();
  expect(plan("Elite").getByText("$39.00")).toBeVisible();
  expect(plan("Pro").getByText("225 AI conversations / month")).toBeVisible();
  const disclosure = screen.getByText("Compare all individual plan allowances").closest("details")!;
  expect(disclosure).not.toHaveAttribute("open");
  fireEvent.click(within(disclosure).getByText("Compare all individual plan allowances"));
  expect(disclosure).toHaveAttribute("open");
  const eliteAllowances = within(screen.getByRole("heading", { name: "Elite allowances" }).parentElement!);
  expect(eliteAllowances.getByText("Unlimited")).toBeVisible();
  expect(eliteAllowances.getByText("Opportunity posts")).toBeVisible();
});

it.each(["network", "malformed"])("fails safely on a %s response and retries without duplicate requests", async (mode) => {
  if (mode === "network") mocks.request.mockRejectedValueOnce(new Error("Private provider detail"));
  else mocks.request.mockResolvedValueOnce({ private: "Private provider detail" });
  let resolve: (value: unknown) => void = () => {};
  mocks.request.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  render(<MarketingPricing />);
  expect(await screen.findByRole("status")).toBeVisible();
  const retry = await screen.findByRole("button", { name: "Retry pricing" });
  expect(screen.getByRole("status")).toHaveTextContent("Live pricing is unavailable right now. Sign up for Free or check back for paid plan prices.");
  expect(screen.queryByText("Private provider detail")).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(retry); fireEvent.click(retry); });
  expect(mocks.request).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Retry pricing" })).not.toBeInTheDocument();
  await act(async () => { resolve(catalog()); });
  expect(plan("Pro").getByText("$9.00")).toBeVisible();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("aborts in-flight catalog work when the landing page is unmounted", async () => {
  let resolve: (value: unknown) => void = () => {};
  mocks.request.mockReturnValue(new Promise((done) => { resolve = done; }));
  const view = render(<MarketingPricing />);
  const requestOptions = mocks.request.mock.calls[0]?.[1] as RequestInit;
  expect(requestOptions.signal?.aborted).toBe(false);
  view.unmount();
  expect(requestOptions.signal?.aborted).toBe(true);
  await act(async () => { resolve(catalog()); });
  expect(screen.queryByText("$9.00")).not.toBeInTheDocument();
});

it("handles Strict Mode cleanup without leaving pricing stuck loading", async () => {
  mocks.request.mockResolvedValue(catalog());
  render(<React.StrictMode><MarketingPricing /></React.StrictMode>);
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  expect(plan("Pro").getByText("$9.00")).toBeVisible();
  expect((mocks.request.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
});

it("shows persisted India prices and keeps the selected currency across a remount", async () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "INR");
  mocks.request.mockResolvedValue(regionalCatalog("INR"));
  const view = render(<MarketingPricing />);
  expect(await screen.findByText("₹299.00")).toBeVisible();
  expect(plan("Elite").getByText("₹799.00")).toBeVisible();
  expect(plan("Business").getByText("₹2,499.00")).toBeVisible();
  expect(mocks.request).toHaveBeenLastCalledWith("/api/plans?currency=INR", expect.anything());
  mocks.request.mockResolvedValue(regionalCatalog("JPY"));
  fireEvent.change(screen.getByRole("combobox", { name: "Pricing region" }), { target: { value: "JPY" } });
  await waitFor(() => expect(plan("Pro").getByText("JPY / month")).toBeVisible());
  expect(plan("Pro").getByText(/1,200/)).toBeVisible();
  expect(localStorage.getItem(PRICING_STORAGE_KEY)).toBe("JPY");
  view.unmount();
  render(<MarketingPricing />);
  await waitFor(() => expect(plan("Pro").getByText("JPY / month")).toBeVisible());
  expect(screen.getByRole("combobox", { name: "Pricing region" })).toHaveValue("JPY");
});

it("aborts stale currency requests and ignores late prices after a rapid region change", async () => {
  let resolveDollar: (value: unknown) => void = () => {};
  let resolveRupee: (value: unknown) => void = () => {};
  mocks.request.mockImplementation((path: string) => path.includes("USD") ? new Promise((resolve) => { resolveDollar = resolve; }) : new Promise((resolve) => { resolveRupee = resolve; }));
  render(<MarketingPricing />);
  expect(mocks.request).toHaveBeenCalledTimes(1);
  const dollarSignal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
  fireEvent.change(screen.getByRole("combobox", { name: "Pricing region" }), { target: { value: "INR" } });
  expect(dollarSignal?.aborted).toBe(true);
  expect(plan("Pro").getByText("Price unavailable")).toBeVisible();
  await act(async () => { resolveRupee(regionalCatalog("INR")); });
  expect(plan("Pro").getByText("₹299.00")).toBeVisible();
  await act(async () => { resolveDollar(regionalCatalog("USD")); });
  expect(plan("Pro").getByText("₹299.00")).toBeVisible();
  expect(plan("Pro").queryByText("$9.00")).not.toBeInTheDocument();
});

it("keeps live provider amounts authoritative when the selected region is not configured", async () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "INR");
  mocks.request.mockResolvedValue(catalog("stripe-compatible"));
  render(<MarketingPricing />);
  expect(await screen.findByText(/Checkout is billed in USD/)).toBeVisible();
  expect(plan("Pro").getByText("USD / month")).toBeVisible();
  expect(plan("Pro").getByText(/19\.00/)).toBeVisible();
  expect(plan("Pro").queryByText("₹299.00")).not.toBeInTheDocument();
  expect(screen.queryByText(/Test mode/)).not.toBeInTheDocument();
});
