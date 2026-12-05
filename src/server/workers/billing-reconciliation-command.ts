import type { BillingReconciliationWorkerOptions } from "./billing-reconciliation-worker";

export const billingReconciliationUsage = "Usage: npm run billing:reconcile -- (--apply or --dry-run) [--full] [--limit=1..1000] [--watch [--interval-ms=1000..300000]]";

export type BillingReconciliationCommandOptions = Pick<BillingReconciliationWorkerOptions, "mode" | "full" | "maxRecords"> & Readonly<{ watch?: true; intervalMs?: number }>;

export function parseBillingReconciliationArguments(args: readonly string[]): BillingReconciliationCommandOptions {
  const unknown = args.filter((argument) => !["--apply", "--dry-run", "--full", "--watch"].includes(argument) && !/^--(?:limit|interval-ms)=\d+$/.test(argument));
  const apply = args.filter((argument) => argument === "--apply").length;
  const dryRun = args.filter((argument) => argument === "--dry-run").length;
  const rawLimits = args.filter((argument) => argument.startsWith("--limit="));
  const maxRecords = Number(rawLimits[0]?.slice(8) ?? "100");
  const watch = args.includes("--watch");
  const rawIntervals = args.filter((argument) => argument.startsWith("--interval-ms="));
  const intervalMs = Number(rawIntervals[0]?.slice("--interval-ms=".length) ?? "5000");
  if (unknown.length || apply + dryRun !== 1 || new Set(args).size !== args.length || rawLimits.length > 1 || !Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > 1000
    || rawIntervals.length > 1 || (rawIntervals.length > 0 && !watch) || !Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 300_000) {
    throw new Error(billingReconciliationUsage);
  }
  return { mode: apply === 1 ? "apply" : "dry-run", full: args.includes("--full"), maxRecords, ...(watch ? { watch: true, intervalMs } : {}) };
}
