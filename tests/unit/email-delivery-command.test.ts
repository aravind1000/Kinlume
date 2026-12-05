import {
  emailDeliveryExitCode,
  executeEmailDeliveryCommand,
  parseEmailDeliveryArguments,
  type EmailDeliveryCommandDependencies,
} from "../../scripts/deliver-email";
import type { EmailWorkerSummary } from "@/server/workers/email-delivery-worker";

function workerSummary(overrides: Partial<EmailWorkerSummary> = {}): EmailWorkerSummary {
  return {
    state: "SUCCEEDED",
    leaseAcquired: true,
    fencingToken: 12n,
    dispatchesProcessed: 1,
    sent: 1,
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

function dependencies(
  runResult: EmailWorkerSummary | Promise<EmailWorkerSummary> = workerSummary(),
): EmailDeliveryCommandDependencies & {
  lines: string[];
  listeners: Map<NodeJS.Signals, () => void>;
  disconnect: ReturnType<typeof vi.fn>;
} {
  const lines: string[] = [];
  const listeners = new Map<NodeJS.Signals, () => void>();
  const disconnect = vi.fn(async () => undefined);
  return {
    lines,
    listeners,
    disconnect,
    runWorker: vi.fn(async () => runResult),
    writeLine: (line) => lines.push(line),
    signalSource: {
      once: (signal, listener) => { listeners.set(signal, listener); },
      off: (signal, listener) => {
        if (listeners.get(signal) === listener) listeners.delete(signal);
      },
    },
  };
}

describe("email delivery command arguments", () => {
  it.each([
    [[], 100],
    [["--limit=1"], 1],
    [["--limit=100"], 100],
  ] as const)("accepts a canonical bounded one-shot limit", (args, expected) => {
    expect(parseEmailDeliveryArguments([...args])).toEqual({ limit: expected });
  });

  it.each([
    ["--limit=0"],
    ["--limit=101"],
    ["--limit=01"],
    ["--limit=1.5"],
    ["--limit", "10"],
    ["--limit=10", "--limit=20"],
    ["--unknown"],
  ])("rejects non-canonical or ambiguous arguments without echoing them", (...args) => {
    expect(() => parseEmailDeliveryArguments(args)).toThrow("Usage: npm run email:deliver -- [--limit=1..100]");
  });
});

describe("email delivery command health semantics", () => {
  it("treats a clean run and a normal lease overlap as healthy", () => {
    expect(emailDeliveryExitCode(workerSummary())).toBe(0);
    expect(emailDeliveryExitCode(workerSummary({ state: "OVERLAP", leaseAcquired: false, dispatchesProcessed: 0, sent: 0 }))).toBe(0);
  });

  it.each([
    workerSummary({ state: "FAILED" }),
    workerSummary({ state: "INTERRUPTED" }),
    workerSummary({ deadLettered: 1, errors: new Map([["DECRYPTION_FAILED", 1]]) }),
    workerSummary({ retried: 1, errors: new Map([["PROVIDER_TIMEOUT", 1]]) }),
    workerSummary({ continuationRequired: true }),
  ])("returns failure for an unhealthy completion", (summary) => {
    expect(emailDeliveryExitCode(summary)).toBe(1);
  });
});

describe("email delivery command lifecycle", () => {
  it("prints exactly one JSON-safe summary, passes the bound, and disconnects", async () => {
    const deps = dependencies(workerSummary({
      fencingToken: 9_007_199_254_740_993n,
      errors: new Map([["PROVIDER_TIMEOUT", 2]]),
    }));

    const exitCode = await executeEmailDeliveryCommand(["--limit=25"], deps);

    expect(exitCode).toBe(0);
    expect(deps.runWorker).toHaveBeenCalledWith(expect.objectContaining({ maxDispatches: 25, signal: expect.any(AbortSignal) }));
    expect(deps.disconnect).toHaveBeenCalledOnce();
    expect(deps.lines).toHaveLength(1);
    expect(JSON.parse(deps.lines[0]!)).toEqual({
      task: "email.delivery",
      healthy: true,
      exitCode: 0,
      summary: {
        state: "SUCCEEDED",
        leaseAcquired: true,
        fencingToken: "9007199254740993",
        dispatchesProcessed: 1,
        sent: 1,
        suppressed: 0,
        superseded: 0,
        deadLettered: 0,
        retried: 0,
        deferred: 0,
        continuationRequired: false,
        errors: { PROVIDER_TIMEOUT: 2 },
      },
    });
    expect(deps.listeners.size).toBe(0);
  });

  it("aborts the worker on SIGTERM, emits one interrupted summary, and uses the conventional exit status", async () => {
    let releaseWorker!: (summary: EmailWorkerSummary) => void;
    const pending = new Promise<EmailWorkerSummary>((resolve) => { releaseWorker = resolve; });
    const deps = dependencies(pending);
    const running = executeEmailDeliveryCommand([], deps);
    await vi.waitFor(() => expect(deps.listeners.has("SIGTERM")).toBe(true));

    deps.listeners.get("SIGTERM")!();
    const signal = vi.mocked(deps.runWorker).mock.calls[0]![0].signal;
    expect(signal?.aborted).toBe(true);
    releaseWorker(workerSummary({ state: "INTERRUPTED", dispatchesProcessed: 0, sent: 0 }));

    expect(await running).toBe(143);
    expect(deps.disconnect).toHaveBeenCalledOnce();
    expect(deps.lines).toHaveLength(1);
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({
      task: "email.delivery",
      healthy: false,
      exitCode: 143,
      signal: "SIGTERM",
      summary: { state: "INTERRUPTED" },
    });
  });

  it("returns one fixed, secret-free failure summary for invalid arguments and runtime failures", async () => {
    const invalid = dependencies();
    expect(await executeEmailDeliveryCommand(["--limit=999", "private@example.com"], invalid)).toBe(2);
    expect(invalid.runWorker).not.toHaveBeenCalled();
    expect(invalid.disconnect).toHaveBeenCalledOnce();
    expect(invalid.lines).toHaveLength(1);
    expect(invalid.lines[0]).not.toContain("private@example.com");
    expect(JSON.parse(invalid.lines[0]!)).toMatchObject({
      healthy: false,
      exitCode: 2,
      summary: { state: "FAILED", errors: { ARGUMENTS_INVALID: 1 } },
    });

    const failed = dependencies();
    vi.mocked(failed.runWorker).mockRejectedValueOnce(new Error("DATABASE_URL=postgres://secret@example.test/private"));
    expect(await executeEmailDeliveryCommand([], failed)).toBe(1);
    expect(failed.lines).toHaveLength(1);
    expect(failed.lines[0]).not.toMatch(/secret|example\.test|DATABASE_URL/i);
    expect(JSON.parse(failed.lines[0]!)).toMatchObject({
      healthy: false,
      exitCode: 1,
      summary: { state: "FAILED", errors: { COMMAND_FAILURE: 1 } },
    });
  });

  it("makes a disconnect failure unhealthy without printing raw error details", async () => {
    const deps = dependencies();
    deps.disconnect.mockRejectedValueOnce(new Error("password=operator-secret"));

    expect(await executeEmailDeliveryCommand([], deps)).toBe(1);
    expect(deps.lines).toHaveLength(1);
    expect(deps.lines[0]).not.toContain("operator-secret");
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({
      healthy: false,
      exitCode: 1,
      summary: { state: "FAILED", errors: { DISCONNECT_FAILED: 1 } },
    });
  });

  it("cleans up a partially installed signal handler and emits one failure summary", async () => {
    const deps = dependencies();
    Object.defineProperty(deps.signalSource, "once", {
      configurable: true,
      value: vi.fn((signal: NodeJS.Signals, listener: () => void) => {
        if (signal === "SIGTERM") throw new Error("secret signal setup detail");
        deps.listeners.set(signal, listener);
      }),
    });

    expect(await executeEmailDeliveryCommand([], deps)).toBe(1);
    expect(deps.runWorker).not.toHaveBeenCalled();
    expect(deps.disconnect).toHaveBeenCalledOnce();
    expect(deps.listeners.size).toBe(0);
    expect(deps.lines).toHaveLength(1);
    expect(deps.lines[0]).not.toContain("secret signal setup detail");
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({
      healthy: false,
      exitCode: 1,
      summary: { state: "FAILED", errors: { SIGNAL_HANDLER_FAILURE: 1 } },
    });
  });
});
