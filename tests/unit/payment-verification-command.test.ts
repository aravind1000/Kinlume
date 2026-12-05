import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyPaymentCredentialMode, executePaymentVerificationCommand, type PaymentVerificationDependencies } from "../../scripts/verify-payment-provider";
import type { PaymentProvider } from "@/server/providers/payment";

function dependencies() {
  const lines: string[] = [];
  const listeners = new Map<"SIGINT" | "SIGTERM", () => void>();
  const provider = {
    name: "stripe-compatible",
    getPrice: vi.fn<PaymentProvider["getPrice"]>().mockResolvedValue({ amount: 99900, currency: "INR", interval: "month" }),
    createCheckout: vi.fn(), createSubscription: vi.fn(), cancelSubscription: vi.fn(),
  };
  return {
    lines, listeners, provider,
    getConfiguration: vi.fn<PaymentVerificationDependencies["getConfiguration"]>().mockResolvedValue({ provider, mode: "test" }),
    writeLine: vi.fn((line: string) => { lines.push(line); }),
    signalSource: {
      once: vi.fn((signal: "SIGINT" | "SIGTERM", listener: () => void) => { listeners.set(signal, listener); }),
      off: vi.fn((signal: "SIGINT" | "SIGTERM") => { listeners.delete(signal); }),
    },
  } satisfies PaymentVerificationDependencies & Record<string, unknown>;
}

afterEach(() => { vi.useRealTimers(); });

describe("read-only payment verification", () => {
  it.each(["stripe-compatible", "razorpay"])("checks all three configured prices without creating payments: %s", async (providerName) => {
    const deps = dependencies();
    deps.provider.name = providerName;
    expect(await executePaymentVerificationCommand([], deps)).toBe(0);
    expect(deps.provider.getPrice.mock.calls.map(([plan]) => plan)).toEqual(["PRO", "ELITE", "BUSINESS"]);
    expect(deps.provider.createCheckout).not.toHaveBeenCalled();
    expect(deps.provider.createSubscription).not.toHaveBeenCalled();
    expect(deps.provider.cancelSubscription).not.toHaveBeenCalled();
    expect(deps.listeners.size).toBe(0);
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ provider: providerName, mode: "test", readOnly: true, healthy: true, chargesCreated: false, webhookVerified: false, checkoutVerified: false, prices: { BUSINESS: { amount: 99900, currency: "INR", interval: "month" } } });
  });

  it("identifies live mode but does not claim a live checkout was tested", async () => {
    const deps = dependencies();
    deps.getConfiguration.mockResolvedValue({ provider: deps.provider, mode: "live" });
    expect(await executePaymentVerificationCommand([], deps)).toBe(0);
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ mode: "live", checkoutVerified: false, chargesCreated: false });
  });

  it.each([["--help"], ["--charge"], ["--key=sentinel"]])("never loads a provider for CLI arguments: %j", async (...args) => {
    const deps = dependencies();
    expect(await executePaymentVerificationCommand(args, deps)).toBe(args[0] === "--help" ? 0 : 2);
    expect(deps.getConfiguration).not.toHaveBeenCalled();
    expect(deps.lines.join()).not.toContain("sentinel");
  });

  it.each(["mock", "sentinel"]) ("does not verify an unsupported provider: %s", async (providerName) => {
    const deps = dependencies();
    deps.provider.name = providerName;
    expect(await executePaymentVerificationCommand([], deps)).toBe(2);
    expect(deps.provider.getPrice).not.toHaveBeenCalled();
    expect(deps.lines.join()).not.toContain("sentinel");
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "PROVIDER_UNSUPPORTED", verified: false });
  });

  it("rejects unknown credential mode before contacting a provider", async () => {
    const deps = dependencies();
    deps.getConfiguration.mockResolvedValue({ provider: deps.provider, mode: "unknown" });
    expect(await executePaymentVerificationCommand([], deps)).toBe(2);
    expect(deps.provider.getPrice).not.toHaveBeenCalled();
  });

  it("sanitizes configuration exceptions", async () => {
    const deps = dependencies();
    deps.getConfiguration.mockRejectedValue(new Error("sentinel credentials"));
    expect(await executePaymentVerificationCommand([], deps)).toBe(2);
    expect(deps.lines.join()).not.toContain("sentinel");
    expect(deps.listeners.size).toBe(0);
  });

  it("fails on a missing business plan and does not report partial verification", async () => {
    const deps = dependencies();
    deps.provider.getPrice.mockImplementation(async (plan) => {
      if (plan === "BUSINESS") throw new Error("sentinel payment key");
      return { amount: 99900, currency: "INR", interval: "month" };
    });
    expect(await executePaymentVerificationCommand([], deps)).toBe(1);
    expect(deps.lines.join()).not.toContain("sentinel");
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "VERIFICATION_FAILED", verified: false });
    expect(JSON.parse(deps.lines[0]!)).not.toHaveProperty("prices");
  });

  it.each([null, { amount: 0, currency: "INR", interval: "month" as const }, { amount: 100, currency: "sentinel", interval: "month" as const }])("rejects invalid paid prices: %j", async (price) => {
    const deps = dependencies();
    deps.provider.getPrice.mockResolvedValue(price);
    expect(await executePaymentVerificationCommand([], deps)).toBe(1);
    expect(deps.lines.join()).not.toContain("sentinel");
  });

  it.each(["SIGINT", "SIGTERM"] as const)("cancels a hanging provider on %s without starting further requests", async (signalName) => {
    const deps = dependencies();
    let rejectLater!: (reason: unknown) => void;
    deps.provider.getPrice.mockImplementation(() => new Promise((_resolve, reject) => { rejectLater = reject; }));
    const running = executePaymentVerificationCommand([], deps);
    await vi.waitFor(() => expect(deps.provider.getPrice).toHaveBeenCalledOnce());
    const signal = deps.provider.getPrice.mock.calls[0]![1]!.signal!;
    deps.listeners.get(signalName)!();
    expect(signal.aborted).toBe(true);
    expect(await running).toBe(signalName === "SIGINT" ? 130 : 143);
    expect(deps.provider.getPrice).toHaveBeenCalledOnce();
    expect(deps.listeners.size).toBe(0);
    rejectLater(new Error("sentinel late response"));
    await Promise.resolve();
    expect(deps.lines).toHaveLength(1);
    expect(deps.lines.join()).not.toContain("sentinel");
  });

  it("enforces a bounded whole-command deadline", async () => {
    vi.useFakeTimers();
    const deps = dependencies();
    deps.provider.getPrice.mockImplementation(() => new Promise(() => undefined));
    const running = executePaymentVerificationCommand([], deps);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(await running).toBe(1);
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "TIMEOUT", verified: false });
    expect(deps.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["stripe-compatible", "sk_test_sentinel", "test"], ["stripe-compatible", "rk_live_sentinel", "live"],
    ["razorpay", "rzp_test_sentinel", "test"], ["razorpay", "rzp_live_sentinel", "live"],
    ["razorpay", "sk_test_sentinel", "unknown"], ["mock", undefined, "unknown"],
  ])("classifies %s credentials without outputting the credential", (provider, credential, expected) => {
    expect(classifyPaymentCredentialMode(provider!, credential)).toBe(expected);
  });
});
