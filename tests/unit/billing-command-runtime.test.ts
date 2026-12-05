import { afterEach, describe, expect, it, vi } from "vitest";
import { executeBillingReconciliationCommand, waitForNextBillingBatch, type BillingCommandDependencies } from "../../scripts/reconcile-billing";
import type { BillingWorkerJsonSummary } from "@/server/workers/billing-reconciliation-worker";

function dependencies() {
  const lines: string[] = [];
  const listeners = new Map<"SIGINT" | "SIGTERM", () => void>();
  const summary: BillingWorkerJsonSummary = {
    state: "SUCCEEDED", mode: "apply", leaseAcquired: true, receiptsChecked: 0, subscriptionsChecked: 0, checkoutsChecked: 0,
    applied: 0, ignored: 0, quarantined: 0, retried: 0, stale: 0, pending: 0, continuationRequired: false, errors: {},
  };
  return {
    lines, listeners, summary,
    initialize: vi.fn<BillingCommandDependencies["initialize"]>().mockResolvedValue(undefined),
    runWorker: vi.fn<BillingCommandDependencies["runWorker"]>().mockResolvedValue(summary),
    shutdown: vi.fn<BillingCommandDependencies["shutdown"]>().mockResolvedValue(undefined),
    wait: vi.fn<BillingCommandDependencies["wait"]>().mockResolvedValue(undefined),
    writeLine: vi.fn((line: string) => { lines.push(line); }),
    signalSource: {
      once: vi.fn((signal: "SIGINT" | "SIGTERM", listener: () => void) => { listeners.set(signal, listener); }),
      off: vi.fn((signal: "SIGINT" | "SIGTERM") => { listeners.delete(signal); }),
    },
  } satisfies BillingCommandDependencies & Record<string, unknown>;
}

afterEach(() => { vi.useRealTimers(); });

describe("billing reconciliation runtime", () => {
  it.each([[], ["--watch"], ["--apply", "--dry-run"], ["--secret=sentinel"]])("rejects missing or ambiguous authorization without initializing: %j", async (...args) => {
    const deps = dependencies();
    expect(await executeBillingReconciliationCommand(args, deps)).toBe(2);
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(deps.runWorker).not.toHaveBeenCalled();
    expect(deps.shutdown).not.toHaveBeenCalled();
    expect(deps.lines.join()).not.toContain("sentinel");
  });

  it("prints help without loading the database or provider", async () => {
    const deps = dependencies();
    expect(await executeBillingReconciliationCommand(["--help"], deps)).toBe(0);
    expect(deps.initialize).not.toHaveBeenCalled();
  });

  it("runs one batch with explicit mode and cleans up", async () => {
    const deps = dependencies();
    expect(await executeBillingReconciliationCommand(["--apply", "--limit=20"], deps)).toBe(0);
    expect(deps.runWorker).toHaveBeenCalledExactlyOnceWith({ mode: "apply", full: false, maxRecords: 20, signal: expect.any(AbortSignal) });
    expect(deps.wait).not.toHaveBeenCalled();
    expect(deps.shutdown).toHaveBeenCalledOnce();
    expect(deps.listeners.size).toBe(0);
  });

  it.each(["SIGINT", "SIGTERM"] as const)("awaits batches without overlap and stops on %s", async (signalName) => {
    const deps = dependencies();
    let finishBatch!: (value: BillingWorkerJsonSummary) => void;
    deps.runWorker.mockImplementationOnce(() => new Promise((resolve) => { finishBatch = resolve; }));
    deps.wait.mockImplementation(async (milliseconds, signal) => {
      expect(milliseconds).toBe(5000);
      expect(deps.runWorker).toHaveBeenCalledTimes(1);
      expect(signal.aborted).toBe(false);
      deps.listeners.get(signalName)!();
    });
    const running = executeBillingReconciliationCommand(["--apply", "--watch"], deps);
    await vi.waitFor(() => expect(deps.runWorker).toHaveBeenCalledOnce());
    expect(deps.wait).not.toHaveBeenCalled();
    finishBatch(deps.summary);
    expect(await running).toBe(signalName === "SIGINT" ? 130 : 143);
    expect(deps.runWorker).toHaveBeenCalledOnce();
    expect(deps.shutdown).toHaveBeenCalledOnce();
    expect(deps.listeners.size).toBe(0);
  });

  it("passes cancellation into an in-flight worker before cleanup", async () => {
    const deps = dependencies();
    deps.runWorker.mockImplementation(async (options) => {
      deps.listeners.get("SIGTERM")!();
      expect(options.signal?.aborted).toBe(true);
      expect(deps.shutdown).not.toHaveBeenCalled();
      return { ...deps.summary, state: "INTERRUPTED" };
    });
    expect(await executeBillingReconciliationCommand(["--dry-run", "--watch"], deps)).toBe(143);
    expect(deps.wait).not.toHaveBeenCalled();
    expect(deps.shutdown).toHaveBeenCalledOnce();
  });

  it("keeps watching after a failed batch without exposing exceptions", async () => {
    const deps = dependencies();
    deps.runWorker.mockRejectedValueOnce(new Error("sentinel payment key"));
    deps.wait.mockImplementation(async () => {
      if (deps.runWorker.mock.calls.length === 2) deps.listeners.get("SIGINT")!();
    });
    expect(await executeBillingReconciliationCommand(["--apply", "--watch"], deps)).toBe(130);
    expect(deps.runWorker).toHaveBeenCalledTimes(2);
    expect(deps.lines.join()).not.toContain("sentinel");
  });

  it("cleans up failed initialization and redacts the exception", async () => {
    const deps = dependencies();
    deps.initialize.mockRejectedValue(new Error("sentinel credentials"));
    expect(await executeBillingReconciliationCommand(["--apply"], deps)).toBe(1);
    expect(deps.runWorker).not.toHaveBeenCalled();
    expect(deps.shutdown).toHaveBeenCalledOnce();
    expect(deps.lines.join()).not.toContain("sentinel");
    expect(deps.listeners.size).toBe(0);
  });

  it("cleans up partial signal registration without starting work", async () => {
    const deps = dependencies();
    deps.signalSource.once.mockImplementation((signal, listener) => {
      if (signal === "SIGTERM") throw new Error("sentinel");
      deps.listeners.set(signal, listener);
    });
    expect(await executeBillingReconciliationCommand(["--apply"], deps)).toBe(1);
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(deps.listeners.size).toBe(0);
    expect(deps.lines.join()).not.toContain("sentinel");
  });

  it.each(["FAILED", "INTERRUPTED"] as const)("returns nonzero for %s batches", async (state) => {
    const deps = dependencies();
    deps.runWorker.mockResolvedValue({ ...deps.summary, state });
    expect(await executeBillingReconciliationCommand(["--apply"], deps)).toBe(1);
  });

  it("treats quarantined and retried work as needing operator attention", async () => {
    for (const counts of [{ quarantined: 1 }, { retried: 1 }]) {
      const deps = dependencies();
      deps.runWorker.mockResolvedValue({ ...deps.summary, ...counts });
      expect(await executeBillingReconciliationCommand(["--apply"], deps)).toBe(1);
    }
  });

  it("interrupts a pending delay and clears timers", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const waiting = waitForNextBillingBatch(5000, controller.signal);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await waiting;
    expect(vi.getTimerCount()).toBe(0);
    await waitForNextBillingBatch(5000, controller.signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});
