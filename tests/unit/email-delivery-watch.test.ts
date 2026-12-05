import { EventEmitter } from "node:events";
import { executeEmailDeliveryCommand } from "../../scripts/deliver-email";
import { parseEmailDeliveryArguments } from "@/server/workers/email-delivery-command";
import {
  runEmailDeliveryWatch,
  waitForNextEmailBatch,
  type EmailDeliveryBatchReport,
} from "@/server/workers/email-delivery-watch";
import type { EmailWorkerSummary } from "@/server/workers/email-delivery-worker";

function summary(overrides: Partial<EmailWorkerSummary> = {}): EmailWorkerSummary {
  return {
    state: "SUCCEEDED",
    leaseAcquired: true,
    fencingToken: 1n,
    dispatchesProcessed: 0,
    sent: 0,
    suppressed: 0,
    superseded: 0,
    deadLettered: 0,
    retried: 0,
    deferred: 0,
    continuationRequired: false,
    errors: new Map(),
    ...overrides,
  };
}

function harness(batches: EmailWorkerSummary[], intervalMs = 5_000) {
  const controller = new AbortController();
  const reports: EmailDeliveryBatchReport[] = [];
  let elapsed = 0;
  let waits = 0;
  const runWorker = vi.fn(async () => batches[runWorker.mock.calls.length - 1]!);
  const wait = vi.fn(async (milliseconds: number) => {
    elapsed += milliseconds;
    waits += 1;
    if (waits >= batches.length) controller.abort();
  });
  return {
    controller,
    reports,
    runWorker,
    wait,
    run: () => runEmailDeliveryWatch({ maxDispatches: 25, intervalMs, signal: controller.signal }, {
      runWorker,
      wait,
      now: () => elapsed,
      report: (report) => reports.push(report),
    }),
  };
}

describe("email watcher arguments", () => {
  it("defaults to a five second poll and accepts either flag order", () => {
    expect(parseEmailDeliveryArguments(["--watch"])).toEqual({ limit: 100, watch: true, intervalMs: 5_000 });
    expect(parseEmailDeliveryArguments(["--interval-ms=1000", "--watch", "--limit=1"]))
      .toEqual({ limit: 1, watch: true, intervalMs: 1_000 });
    expect(parseEmailDeliveryArguments(["--watch", "--limit=100", "--interval-ms=60000"]))
      .toEqual({ limit: 100, watch: true, intervalMs: 60_000 });
  });

  it.each([
    ["--watch", "--watch"],
    ["--watch=true"],
    ["--interval-ms=5000"],
    ["--watch", "--interval-ms=999"],
    ["--watch", "--interval-ms=60001"],
    ["--watch", "--interval-ms=05000"],
    ["--watch", "--interval-ms=1000.5"],
    ["--watch", "--interval-ms=1000", "--interval-ms=1000"],
    ["--watch", "--interval-ms=Infinity"],
    ["--watch", "--limit=0"],
    ["--watch", "--limit=101"],
  ])("rejects invalid/ambiguous watcher flags", (...args) => {
    expect(() => parseEmailDeliveryArguments(args)).toThrow("Usage:");
  });
});

describe("email watcher delivery loop", () => {
  it("drains a bounded backlog with a nonzero delay and then resumes normal polling", async () => {
    const worker = harness([
      summary({ dispatchesProcessed: 25, sent: 25, continuationRequired: true }),
      summary(),
    ]);
    expect((await worker.run()).state).toBe("INTERRUPTED");
    expect(worker.wait.mock.calls.map(([delay]) => delay)).toEqual([1_000, 5_000]);
    expect(worker.runWorker).toHaveBeenCalledTimes(2);
    expect(worker.runWorker).toHaveBeenCalledWith({ maxDispatches: 25, signal: worker.controller.signal });
    expect(worker.reports[0]).toMatchObject({ healthy: true, watching: true, nextPollMs: 1_000 });
  });

  it("backs off consecutive failures, caps the delay, and resets after recovery", async () => {
    const failed = summary({ state: "FAILED", errors: new Map([["WORKER_FAILURE", 1]]) });
    const worker = harness([...Array.from({ length: 6 }, () => failed), summary(), failed]);
    await worker.run();
    expect(worker.wait.mock.calls.map(([delay]) => delay)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 5_000, 5_000]);
  });

  it("treats lease overlap as normal, waits before retry, and emits throttled heartbeats", async () => {
    const worker = harness(Array.from({ length: 14 }, (_, index) => summary({
      state: "OVERLAP", leaseAcquired: false, fencingToken: BigInt(index + 1),
    })));
    await worker.run();
    expect(worker.runWorker).toHaveBeenCalledTimes(14);
    expect(worker.wait.mock.calls.every(([delay]) => delay === 5_000)).toBe(true);
    expect(worker.reports).toHaveLength(2);
    expect(worker.reports.every((report) => report.healthy)).toBe(true);
  });

  it("throttles identical idle success reports despite changing fencing tokens", async () => {
    const worker = harness(Array.from({ length: 14 }, (_, index) => summary({ fencingToken: BigInt(index + 1) })));
    await worker.run();
    expect(worker.reports).toHaveLength(2);
  });

  it("backs off retry/dead-letter failures even when the worker completed its batch", async () => {
    const worker = harness([
      summary({ retried: 1, continuationRequired: true }),
      summary({ deadLettered: 1 }),
    ]);
    await worker.run();
    expect(worker.wait.mock.calls.map(([delay]) => delay)).toEqual([5_000, 10_000]);
    expect(worker.reports[0]?.healthy).toBe(false);
  });

  it("recovers from a thrown provider/database exception without exposing its contents", async () => {
    const worker = harness([summary(), summary()]);
    worker.runWorker.mockRejectedValueOnce(new Error("smtp://secret-password@private-recipient.test"));
    await worker.run();
    expect(worker.runWorker).toHaveBeenCalledTimes(2);
    expect(worker.reports[0]?.summary.errors).toEqual({ COMMAND_FAILURE: 1 });
    expect(JSON.stringify(worker.reports)).not.toMatch(/secret-password|private-recipient/);
  });

  it("sanitizes malformed diagnostics and serializes bigints safely", async () => {
    const worker = harness([summary({
      state: "FAILED",
      fencingToken: 9_007_199_254_740_999n,
      errors: new Map([["private@example.test", 3], ["PROVIDER_TIMEOUT", Number.NaN]]),
    })]);
    await worker.run();
    expect(worker.reports[0]?.summary).toMatchObject({
      fencingToken: "9007199254740999",
      errors: { UNEXPECTED_FAILURE: 3, PROVIDER_TIMEOUT: 1 },
    });
    expect(JSON.stringify(worker.reports)).not.toContain("private@example.test");
  });

  it("does not overlap in-flight batches or start work after cancellation", async () => {
    const worker = harness([summary(), summary()]);
    let finish!: (result: EmailWorkerSummary) => void;
    worker.runWorker.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const running = worker.run();
    expect(worker.runWorker).toHaveBeenCalledTimes(1);
    expect(worker.wait).not.toHaveBeenCalled();
    worker.controller.abort();
    finish(summary());
    expect((await running).state).toBe("INTERRUPTED");
    expect(worker.runWorker).toHaveBeenCalledTimes(1);
    expect(worker.wait).not.toHaveBeenCalled();
    expect(worker.reports).toHaveLength(0);
  });

  it("stops before acquiring a lease if already cancelled", async () => {
    const worker = harness([summary()]);
    worker.controller.abort();
    expect((await worker.run()).state).toBe("INTERRUPTED");
    expect(worker.runWorker).not.toHaveBeenCalled();
  });

  it("terminates safely if its polling timer fails", async () => {
    const worker = harness([summary()]);
    worker.wait.mockRejectedValueOnce(new Error("private timer details"));
    expect(await worker.run()).toMatchObject({ state: "FAILED", errors: new Map([["WATCH_WAIT_FAILED", 1]]) });
    expect(worker.runWorker).toHaveBeenCalledOnce();
  });

  it.each([0, 999, 60_001, Number.NaN, Number.POSITIVE_INFINITY])("enforces interval bounds for direct callers", async (intervalMs) => {
    const worker = harness([summary()], intervalMs);
    await expect(worker.run()).rejects.toThrow("outside the supported bounds");
    expect(worker.runWorker).not.toHaveBeenCalled();
  });
});

describe("email watch command lifecycle", () => {
  it.each(["SIGINT", "SIGTERM"] as const)("awaits cancellation and disconnects once on %s", async (signal) => {
    const source = new EventEmitter();
    const lines: string[] = [];
    const disconnect = vi.fn(async () => undefined);
    const runWorker = vi.fn(async () => summary());
    const exit = await executeEmailDeliveryCommand(["--watch"], {
      runWorker,
      disconnect,
      writeLine: (line) => lines.push(line),
      signalSource: source,
      wait: async () => {
        expect(disconnect).not.toHaveBeenCalled();
        source.emit(signal);
      },
    });
    expect(exit).toBe(signal === "SIGINT" ? 130 : 143);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(runWorker).toHaveBeenCalledOnce();
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ signal, watching: true, exitCode: exit, summary: { state: "INTERRUPTED" } });
    expect(source.listenerCount("SIGINT") + source.listenerCount("SIGTERM")).toBe(0);
  });

  it("reports a fatal wait error, cleans up, and exits without spinning", async () => {
    const disconnect = vi.fn(async () => undefined);
    const lines: string[] = [];
    const exit = await executeEmailDeliveryCommand(["--watch"], {
      runWorker: async () => summary(),
      disconnect,
      writeLine: (line) => lines.push(line),
      signalSource: new EventEmitter(),
      wait: async () => { throw new Error("private failure"); },
    });
    expect(exit).toBe(1);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ summary: { errors: { WATCH_WAIT_FAILED: 1 } } });
    expect(lines.join(" ")).not.toContain("private failure");
  });
});

describe("abortable email polling delay", () => {
  afterEach(() => vi.useRealTimers());

  it("removes its timer and abort listener immediately on shutdown", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const pending = waitForNextEmailBatch(5_000, controller.signal);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await pending;
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("finishes after the interval and skips timers for an already stopped worker", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const finished = vi.fn();
    const pending = waitForNextEmailBatch(1_000, controller.signal).then(finished);
    await vi.advanceTimersByTimeAsync(999);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(finished).toHaveBeenCalledOnce();
    controller.abort();
    await waitForNextEmailBatch(1_000, controller.signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});
