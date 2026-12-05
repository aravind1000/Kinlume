import { emailCommandJsonSummary, failedEmailCommandSummary } from "./email-delivery-command";
import type { EmailDeliveryWorkerOptions, EmailWorkerJsonSummary, EmailWorkerSummary } from "./email-delivery-worker";

const MAX_BACKOFF_MS = 60_000;
const HEARTBEAT_MS = 60_000;
const BACKLOG_DELAY_MS = 1_000;

export type EmailDeliveryWatchOptions = Readonly<{
  maxDispatches: number;
  intervalMs: number;
  signal: AbortSignal;
}>;

export type EmailDeliveryBatchReport = Readonly<{
  task: "email.delivery";
  watching: true;
  healthy: boolean;
  nextPollMs: number;
  summary: EmailWorkerJsonSummary;
}>;

export type EmailDeliveryWatchDependencies = Readonly<{
  runWorker: (options: EmailDeliveryWorkerOptions) => Promise<EmailWorkerSummary>;
  report: (report: EmailDeliveryBatchReport) => void;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}>;

/** Keep the worker alive while idle, but cancel its timer immediately on shutdown. */
export function waitForNextEmailBatch(milliseconds: number, signal: AbortSignal): Promise<void> {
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

function healthyBatch(summary: EmailWorkerSummary): boolean {
  return summary.state === "OVERLAP"
    || (summary.state === "SUCCEEDED" && summary.deadLettered === 0 && summary.retried === 0);
}

/**
 * Sequential lease-protected batches reuse the durable worker's claims, retry times,
 * source authorization and shutdown logic. Neither overlap nor backlog is a failure.
 */
export async function runEmailDeliveryWatch(
  options: EmailDeliveryWatchOptions,
  dependencies: EmailDeliveryWatchDependencies,
): Promise<EmailWorkerSummary> {
  if (!Number.isSafeInteger(options.maxDispatches) || options.maxDispatches < 1 || options.maxDispatches > 100
    || !Number.isSafeInteger(options.intervalMs) || options.intervalMs < 1_000 || options.intervalMs > 60_000) {
    throw new RangeError("Email watcher options are outside the supported bounds");
  }
  const wait = dependencies.wait ?? waitForNextEmailBatch;
  const now = dependencies.now ?? Date.now;
  let summary: EmailWorkerSummary = { ...failedEmailCommandSummary("INTERRUPTED"), state: "INTERRUPTED", errors: new Map() };
  let failures = 0;
  let lastReportAt: number | undefined;
  let lastFingerprint: string | undefined;

  while (!options.signal.aborted) {
    try {
      summary = await dependencies.runWorker({ maxDispatches: options.maxDispatches, signal: options.signal });
    } catch {
      summary = failedEmailCommandSummary("COMMAND_FAILURE");
    }
    if (options.signal.aborted) break;
    const healthy = healthyBatch(summary);
    failures = healthy ? 0 : Math.min(failures + 1, 10);
    const nextPollMs = !healthy
      ? Math.min(MAX_BACKOFF_MS, options.intervalMs * 2 ** (failures - 1))
      : summary.state === "SUCCEEDED" && summary.continuationRequired && summary.dispatchesProcessed > 0
        ? BACKLOG_DELAY_MS
        : options.intervalMs;
    const jsonSummary = emailCommandJsonSummary(summary);
    // Fencing tokens change every idle lease acquisition; omit them from log deduplication.
    const fingerprint = JSON.stringify({ state: summary.state, healthy, errors: jsonSummary.errors });
    const timestamp = now();
    if (lastReportAt === undefined || summary.dispatchesProcessed > 0 || fingerprint !== lastFingerprint || timestamp - lastReportAt >= HEARTBEAT_MS) {
      dependencies.report({ task: "email.delivery", watching: true, healthy, nextPollMs, summary: jsonSummary });
      lastReportAt = timestamp;
      lastFingerprint = fingerprint;
    }
    try {
      await wait(nextPollMs, options.signal);
    } catch {
      if (options.signal.aborted) break;
      return failedEmailCommandSummary("WATCH_WAIT_FAILED");
    }
  }
  return { ...summary, state: "INTERRUPTED" };
}
