import { describe, expect, it } from "vitest";
import {
  accountDeletionRetryDelayMs,
  classifyAccountDeletionFailure,
  parseAccountDeletionWorkerOptions,
} from "@/server/workers/account-deletion-worker";

describe("account deletion cleanup worker contracts", () => {
  it("uses deterministic bounded retry scheduling", () => {
    expect(accountDeletionRetryDelayMs("cleanup-a", 3)).toBe(accountDeletionRetryDelayMs("cleanup-a", 3));
    expect(accountDeletionRetryDelayMs("cleanup-a", 1)).toBeGreaterThanOrEqual(48_000);
    expect(accountDeletionRetryDelayMs("cleanup-a", 99)).toBeLessThanOrEqual(21_600_000);
  });

  it("persists only bounded error codes, never arbitrary provider messages", () => {
    expect(classifyAccountDeletionFailure(new Error("secret object key and token"))).toBe("STORAGE_REMOVE_FAILED");
    expect(classifyAccountDeletionFailure(new TypeError("bad runtime"))).toBe("STORAGE_REMOVE_FAILED");
  });

  it("bounds operational command work", () => {
    expect(parseAccountDeletionWorkerOptions([])).toEqual({ maxJobs: 25, maxObjectsPerJob: 25 });
    expect(parseAccountDeletionWorkerOptions(["--limit=4", "--object-limit=7"])).toEqual({ maxJobs: 4, maxObjectsPerJob: 7 });
    expect(() => parseAccountDeletionWorkerOptions(["--limit=0"])).toThrow(/Usage:/);
    expect(() => parseAccountDeletionWorkerOptions(["--object-limit=101"])).toThrow(/Usage:/);
    expect(() => parseAccountDeletionWorkerOptions(["--secret=x"])).toThrow(/Usage:/);
  });
});
