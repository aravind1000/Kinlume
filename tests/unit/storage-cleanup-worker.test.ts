import { describe, expect, it } from "vitest";
import {
  classifyStorageCleanupFailure,
  parseStorageCleanupWorkerOptions,
  storageCleanupFailureDisposition,
  storageCleanupRetryDelayMs,
} from "@/server/workers/storage-cleanup-worker";

describe("storage cleanup worker contracts", () => {
  it("accepts one bounded limit and rejects ambiguous command arguments", () => {
    expect(parseStorageCleanupWorkerOptions([])).toEqual({ maxObjects: 50 });
    expect(parseStorageCleanupWorkerOptions(["--limit=7"])).toEqual({ maxObjects: 7 });
    expect(() => parseStorageCleanupWorkerOptions(["--limit=0"])).toThrow(/Usage/);
    expect(() => parseStorageCleanupWorkerOptions(["--limit=7", "--limit=8"])).toThrow(/Usage/);
    expect(() => parseStorageCleanupWorkerOptions(["--apply"])).toThrow(/Usage/);
  });

  it("uses deterministic bounded backoff without persisting provider details", () => {
    expect(storageCleanupRetryDelayMs("object-a", 3)).toBe(storageCleanupRetryDelayMs("object-a", 3));
    expect(storageCleanupRetryDelayMs("object-a", 1)).toBeGreaterThanOrEqual(48_000);
    expect(storageCleanupRetryDelayMs("object-a", 99)).toBeLessThanOrEqual(21_600_000);
    expect(classifyStorageCleanupFailure(new Error("secret bucket/key"))).toBe("STORAGE_REMOVE_FAILED");
  });

  it("dead-letters at the bounded attempt limit and never retries terminal rows automatically", () => {
    expect(storageCleanupFailureDisposition(1)).toBe("RETRY");
    expect(storageCleanupFailureDisposition(7)).toBe("RETRY");
    expect(storageCleanupFailureDisposition(8)).toBe("DEAD_LETTER");
    expect(storageCleanupFailureDisposition(100)).toBe("DEAD_LETTER");
  });
});
