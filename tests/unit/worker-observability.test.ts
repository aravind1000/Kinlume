import { beforeEach, describe, expect, it, vi } from "vitest";

const telemetry = vi.hoisted(() => ({
  measurements: [] as Array<{
    name: string;
    attributes: Readonly<Record<string, unknown>>;
    threw: boolean;
  }>,
  signals: [] as Array<{
    name: string;
    attributes: Readonly<Record<string, unknown>>;
  }>,
}));

vi.mock("@/lib/observability", () => ({
  measureOperation: async <T>(
    name: string,
    attributes: Readonly<Record<string, unknown>>,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const measurement = { name, attributes: { ...attributes }, threw: false };
    telemetry.measurements.push(measurement);
    try {
      return await operation();
    } catch (error) {
      measurement.threw = true;
      throw error;
    }
  },
  recordOperationSignal: (name: string, attributes: Readonly<Record<string, unknown>>) => {
    telemetry.signals.push({ name, attributes: { ...attributes } });
  },
}));

import { measureWorkerRun } from "@/server/workers/observability";

beforeEach(() => {
  telemetry.measurements.length = 0;
  telemetry.signals.length = 0;
});

describe("worker run observability", () => {
  it.each([
    ["OVERLAP", "overlap", "none"],
    ["INTERRUPTED", "interrupted", "aborted"],
    ["FAILED", "error", "internal"],
  ] as const)("emits a fixed signal for %s without summary contents", async (state, outcome, error) => {
    const sentinel = "private-job-id-and-object-key";

    await expect(measureWorkerRun("storage-object-cleanup", async () => ({
      state,
      errors: new Map([[sentinel, 1]]),
    }))).resolves.toMatchObject({ state });

    expect(telemetry.measurements).toEqual([{
      name: "worker.run",
      attributes: { worker: "storage-object-cleanup" },
      threw: false,
    }]);
    expect(telemetry.signals).toEqual([{
      name: "worker.run",
      attributes: { worker: "storage-object-cleanup", outcome, error },
    }]);
    expect(JSON.stringify(telemetry)).not.toContain(sentinel);
  });

  it("lets the measured boundary classify unexpected throws", async () => {
    await expect(measureWorkerRun("email-delivery", async () => {
      throw new Error("private-dispatch-id");
    })).rejects.toThrow("private-dispatch-id");

    expect(telemetry.measurements).toEqual([{
      name: "worker.run",
      attributes: { worker: "email-delivery" },
      threw: true,
    }]);
    expect(telemetry.signals).toEqual([]);
  });
});
