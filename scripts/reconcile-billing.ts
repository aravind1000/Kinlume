import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { billingReconciliationUsage, parseBillingReconciliationArguments } from "../src/server/workers/billing-reconciliation-command";
import type { BillingReconciliationWorkerOptions, BillingWorkerJsonSummary } from "../src/server/workers/billing-reconciliation-worker";

type BillingSignal = "SIGINT" | "SIGTERM";

export type BillingCommandDependencies = Readonly<{
  initialize: () => Promise<void>;
  runWorker: (options: BillingReconciliationWorkerOptions) => Promise<BillingWorkerJsonSummary>;
  shutdown: () => Promise<void>;
  wait: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  writeLine: (line: string) => void;
  signalSource: Readonly<{
    once: (signal: BillingSignal, listener: () => void) => unknown;
    off: (signal: BillingSignal, listener: () => void) => unknown;
  }>;
}>;

/** A cancellable delay between completed batches, never an overlapping timer. */
export function waitForNextBillingBatch(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}

const defaultDependencies: BillingCommandDependencies = {
  initialize: async () => {
    // Match Next.js environment precedence before any credentialed service loads.
    Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? "development" });
    loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
    const { initializeTelemetry } = await import("../src/lib/observability");
    initializeTelemetry();
  },
  runWorker: async (options) => {
    const { runBillingReconciliationWorker, toBillingWorkerJsonSummary } = await import("../src/server/workers/billing-reconciliation-worker");
    return toBillingWorkerJsonSummary(await runBillingReconciliationWorker(options));
  },
  shutdown: async () => {
    try {
      const { prisma } = await import("../src/lib/db/prisma");
      await prisma.$disconnect();
    } finally {
      const { shutdownTelemetry } = await import("../src/lib/observability");
      await shutdownTelemetry();
    }
  },
  wait: waitForNextBillingBatch,
  writeLine: (line) => { process.stdout.write(`${line}\n`); },
  signalSource: process,
};

export async function executeBillingReconciliationCommand(
  args: readonly string[],
  dependencies: BillingCommandDependencies = defaultDependencies,
): Promise<number> {
  function report(code: string, message: string, healthy = false): void {
    dependencies.writeLine(JSON.stringify({ task: "billing.reconciliation", healthy, code, message }));
  }
  if (args.length === 1 && args[0] === "--help") {
    report("HELP", billingReconciliationUsage);
    return 0;
  }
  let options: ReturnType<typeof parseBillingReconciliationArguments>;
  try { options = parseBillingReconciliationArguments(args); } catch {
    report("ARGUMENTS_INVALID", billingReconciliationUsage);
    return 2;
  }

  const controller = new AbortController();
  let receivedSignal: BillingSignal | undefined;
  let sigintInstalled = false;
  let sigtermInstalled = false;
  let initialized = false;
  let exitCode = 0;
  const interrupt = (signal: BillingSignal) => { receivedSignal ??= signal; controller.abort(); };
  const onSigint = () => interrupt("SIGINT");
  const onSigterm = () => interrupt("SIGTERM");
  try {
    dependencies.signalSource.once("SIGINT", onSigint);
    sigintInstalled = true;
    dependencies.signalSource.once("SIGTERM", onSigterm);
    sigtermInstalled = true;
    initialized = true;
    await dependencies.initialize();
    const { watch, intervalMs, ...workerOptions } = options;
    while (!controller.signal.aborted) {
      try {
        const summary = await dependencies.runWorker({ ...workerOptions, signal: controller.signal });
        const healthy = summary.state === "OVERLAP" || (summary.state === "SUCCEEDED" && summary.quarantined === 0 && summary.retried === 0);
        dependencies.writeLine(JSON.stringify({ task: "billing.reconciliation", healthy, watching: Boolean(watch), ...summary }));
        if (!healthy) exitCode = 1;
      } catch {
        report("COMMAND_FAILURE", "Billing reconciliation failed. Check payment/database configuration; no successful completion was recorded.");
        exitCode = 1;
      }
      if (!watch || controller.signal.aborted) break;
      await dependencies.wait(intervalMs!, controller.signal);
    }
  } catch {
    report("STARTUP_OR_WAIT_FAILURE", "Billing worker could not continue. Check configuration and restart the worker.");
    exitCode = 1;
  } finally {
    if (initialized) {
      try { await dependencies.shutdown(); } catch {
        report("SHUTDOWN_FAILED", "Billing worker cleanup did not complete successfully.");
        exitCode = 1;
      }
    }
    if (sigintInstalled) {
      try { dependencies.signalSource.off("SIGINT", onSigint); } catch { /* Best-effort process cleanup. */ }
    }
    if (sigtermInstalled) {
      try { dependencies.signalSource.off("SIGTERM", onSigterm); } catch { /* Best-effort process cleanup. */ }
    }
  }
  if (receivedSignal) {
    report("STOPPED", "Billing worker stopped; no further batches will start.");
    return receivedSignal === "SIGINT" ? 130 : 143;
  }
  return exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void executeBillingReconciliationCommand(process.argv.slice(2)).then((code) => { process.exitCode = code; }, () => { process.exitCode = 1; });
}
