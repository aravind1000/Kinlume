import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import type { PaidPlan, PaymentProvider, PlanPrice } from "../src/server/providers/payment";

type VerificationSignal = "SIGINT" | "SIGTERM";
type PaymentMode = "test" | "live" | "unknown";
type PaymentVerificationProvider = Pick<PaymentProvider, "name" | "getPrice">;

export type PaymentVerificationDependencies = Readonly<{
  getConfiguration: () => Promise<Readonly<{ provider: PaymentVerificationProvider; mode: PaymentMode }>>;
  writeLine: (line: string) => void;
  signalSource: Readonly<{
    once: (signal: VerificationSignal, listener: () => void) => unknown;
    off: (signal: VerificationSignal, listener: () => void) => unknown;
  }>;
}>;

export function classifyPaymentCredentialMode(provider: string, credential: string | undefined): PaymentMode {
  if (provider === "stripe-compatible") {
    if (/^(?:sk|rk)_test_/.test(credential ?? "")) return "test";
    if (/^(?:sk|rk)_live_/.test(credential ?? "")) return "live";
  }
  if (provider === "razorpay") {
    if (/^rzp_test_/.test(credential ?? "")) return "test";
    if (/^rzp_live_/.test(credential ?? "")) return "live";
  }
  return "unknown";
}

const defaultDependencies: PaymentVerificationDependencies = {
  getConfiguration: async () => {
    Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? "development" });
    loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
    const [{ getEnv }, { getPaymentProvider }] = await Promise.all([
      import("../src/lib/config/env"), import("../src/server/providers/payment"),
    ]);
    const env = getEnv();
    const provider = getPaymentProvider();
    return { provider, mode: classifyPaymentCredentialMode(provider.name, provider.name === "razorpay" ? process.env.PAYMENT_KEY_ID : env.PAYMENT_SECRET) };
  },
  writeLine: (line) => { process.stdout.write(`${line}\n`); },
  signalSource: process,
};

function validatePrice(price: PlanPrice | null): PlanPrice {
  if (!price || !Number.isSafeInteger(price.amount) || price.amount <= 0 || !/^[A-Z]{3}$/.test(price.currency) || price.interval !== "month") {
    throw new Error("INVALID_PRICE");
  }
  return { amount: price.amount, currency: price.currency, interval: price.interval };
}

async function abortable<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new Error("ABORTED");
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      onAbort = () => reject(new Error("ABORTED"));
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve().then(() => {
        if (signal.aborted) throw new Error("ABORTED");
        return operation();
      }).then(resolve, reject);
    });
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** Fetches three configured prices only: no DB, checkout, customer, subscription or charge writes. */
export async function executePaymentVerificationCommand(
  args: readonly string[],
  dependencies: PaymentVerificationDependencies = defaultDependencies,
): Promise<number> {
  const usage = "Usage: npm run payment:verify -- [--help]. Checks provider authentication and monthly PRO, ELITE and BUSINESS prices. Never creates customers, subscriptions or charges.";
  const controller = new AbortController();
  let signalReceived: VerificationSignal | undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sigintInstalled = false;
  let sigtermInstalled = false;
  let selectedProvider: "stripe-compatible" | "razorpay" | undefined;
  let mode: PaymentMode = "unknown";
  const prices: Partial<Record<PaidPlan, PlanPrice>> = {};
  const interrupt = (signal: VerificationSignal) => { signalReceived ??= signal; controller.abort(); };
  const onSigint = () => interrupt("SIGINT");
  const onSigterm = () => interrupt("SIGTERM");
  function finish(code: string, message: string, requestedExit: number): number {
    const exitCode = signalReceived === "SIGINT" ? 130 : signalReceived === "SIGTERM" ? 143 : requestedExit;
    const verified = code === "VERIFIED" && !signalReceived && !timedOut;
    dependencies.writeLine(JSON.stringify({
      task: "payment.verify", healthy: verified, verified, readOnly: true, chargesCreated: false,
      ...(selectedProvider ? { provider: selectedProvider, mode } : {}),
      exitCode,
      code: signalReceived ? "ABORTED" : timedOut ? "TIMEOUT" : code,
      message: signalReceived ? "Payment verification was interrupted. No payment was created." : timedOut ? "Payment verification timed out. Check network access and retry." : message,
      ...(verified ? { prices, webhookVerified: false, checkoutVerified: false } : {}),
    }));
    return exitCode;
  }
  if (args.length === 1 && args[0] === "--help") return finish("HELP", usage, 0);
  if (args.length !== 0) return finish("ARGUMENTS_INVALID", usage, 2);
  try {
    dependencies.signalSource.once("SIGINT", onSigint);
    sigintInstalled = true;
    dependencies.signalSource.once("SIGTERM", onSigterm);
    sigtermInstalled = true;
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, 35_000);
    let configuration: Awaited<ReturnType<PaymentVerificationDependencies["getConfiguration"]>>;
    try { configuration = await abortable(dependencies.getConfiguration, controller.signal); } catch {
      return finish("CONFIGURATION_INVALID", "Payment configuration is invalid. Check the selected provider, keys, webhook secret and three plan IDs.", 2);
    }
    const { provider } = configuration;
    if (provider.name !== "stripe-compatible" && provider.name !== "razorpay") {
      return finish("PROVIDER_UNSUPPORTED", "Select and configure stripe-compatible or razorpay. Mock mode cannot verify a real payment gateway.", 2);
    }
    selectedProvider = provider.name;
    mode = ["test", "live"].includes(configuration.mode) ? configuration.mode : "unknown";
    if (mode === "unknown") return finish("CONFIGURATION_INVALID", "The configured gateway credential does not identify test or live mode.", 2);
    try {
      for (const code of ["PRO", "ELITE", "BUSINESS"] as const) {
        prices[code] = validatePrice(await abortable(() => provider.getPrice(code, { signal: controller.signal }), controller.signal));
      }
    } catch {
      return finish("VERIFICATION_FAILED", "Could not verify all three paid plans. Check account authentication, plan IDs, enabled monthly recurring prices and network access.", 1);
    }
    return finish("VERIFIED", "Authentication and three monthly prices verified. Amounts are in currency minor units. No customer, subscription or charge was created; webhook delivery and checkout still require testing.", 0);
  } catch {
    return finish("VERIFICATION_FAILED", "Payment verification could not run. Check runtime configuration and retry.", 1);
  } finally {
    if (timer) clearTimeout(timer);
    if (sigintInstalled) {
      try { dependencies.signalSource.off("SIGINT", onSigint); } catch { /* Best-effort cleanup. */ }
    }
    if (sigtermInstalled) {
      try { dependencies.signalSource.off("SIGTERM", onSigterm); } catch { /* Best-effort cleanup. */ }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void executePaymentVerificationCommand(process.argv.slice(2)).then((code) => { process.exitCode = code; }, () => { process.exitCode = 1; });
}
