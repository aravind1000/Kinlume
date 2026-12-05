import { measureOperation, recordOperationSignal } from "@/lib/observability";
import { WORKER_NAMES } from "@/lib/observability/registry";

export type WorkerName = typeof WORKER_NAMES[number];
export type WorkerRunState = "SUCCEEDED" | "FAILED" | "INTERRUPTED" | "OVERLAP";

export async function measureWorkerRun<T extends Readonly<{ state: WorkerRunState }>>(
  worker: WorkerName,
  operation: () => Promise<T>,
): Promise<T> {
  return measureOperation("worker.run", { worker }, async () => {
    const result = await operation();
    if (result.state === "OVERLAP") {
      recordOperationSignal("worker.run", { worker, outcome: "overlap", error: "none" });
    } else if (result.state === "INTERRUPTED") {
      recordOperationSignal("worker.run", { worker, outcome: "interrupted", error: "aborted" });
    } else if (result.state === "FAILED") {
      recordOperationSignal("worker.run", { worker, outcome: "error", error: "internal" });
    }
    return result;
  });
}
