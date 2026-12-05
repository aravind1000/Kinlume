import type { EmailWorkerJsonSummary, EmailWorkerSummary } from "./email-delivery-worker";

export const emailDeliveryUsage = "Usage: npm run email:deliver -- [--limit=1..100] [--watch [--interval-ms=1000..60000]]";

export type EmailDeliveryArguments = Readonly<{ limit: number }> | Readonly<{
  limit: number;
  watch: true;
  intervalMs: number;
}>;

/** Explicit bounds prevent accidental hot polling and ambiguous duplicate flags. */
export function parseEmailDeliveryArguments(args: readonly string[]): EmailDeliveryArguments {
  let limit = 100;
  let watch = false;
  let intervalMs = 5_000;
  const seen = new Set<string>();
  for (const argument of args) {
    const key = argument.split("=", 1)[0]!;
    if (seen.has(key)) throw new Error(emailDeliveryUsage);
    seen.add(key);
    if (argument === "--watch") {
      watch = true;
    } else if (/^--limit=(?:[1-9]|[1-9][0-9]|100)$/.test(argument)) {
      limit = Number(argument.slice("--limit=".length));
    } else if (/^--interval-ms=[1-9][0-9]*$/.test(argument)) {
      intervalMs = Number(argument.slice("--interval-ms=".length));
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 60_000) {
        throw new Error(emailDeliveryUsage);
      }
    } else {
      throw new Error(emailDeliveryUsage);
    }
  }
  if (!watch && seen.has("--interval-ms")) throw new Error(emailDeliveryUsage);
  return watch ? { limit, watch: true, intervalMs } : { limit };
}

/** One-shot mode retains its strict "queue drained without errors" contract. */
export function emailDeliveryExitCode(summary: EmailWorkerSummary): number {
  if (summary.state === "OVERLAP") return 0;
  if (summary.state !== "SUCCEEDED" || summary.deadLettered > 0 || summary.retried > 0 || summary.continuationRequired) return 1;
  return 0;
}

export function failedEmailCommandSummary(code: string): EmailWorkerSummary {
  return {
    state: "FAILED",
    leaseAcquired: false,
    dispatchesProcessed: 0,
    sent: 0,
    suppressed: 0,
    superseded: 0,
    deadLettered: 0,
    retried: 0,
    deferred: 0,
    continuationRequired: false,
    errors: new Map([[code, 1]]),
  };
}

/** Do not import the credentialed worker module merely to serialize diagnostics. */
export function emailCommandJsonSummary(summary: EmailWorkerSummary): EmailWorkerJsonSummary {
  const { fencingToken, errors, ...rest } = summary;
  const safeErrors = new Map<string, number>();
  for (const [rawCode, rawCount] of errors) {
    const code = /^[A-Z][A-Z0-9_]{0,99}$/.test(rawCode) ? rawCode : "UNEXPECTED_FAILURE";
    const count = Number.isSafeInteger(rawCount) && rawCount > 0 ? rawCount : 1;
    safeErrors.set(code, (safeErrors.get(code) ?? 0) + count);
  }
  return {
    ...rest,
    ...(fencingToken === undefined ? {} : { fencingToken: fencingToken.toString(10) }),
    errors: Object.fromEntries([...safeErrors].sort(([left], [right]) => left.localeCompare(right))),
  };
}
