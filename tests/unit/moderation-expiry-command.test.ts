import { describe, expect, it } from "vitest";
import { moderationExpiryExitCode, parseModerationExpiryArguments } from "../../scripts/expire-moderation";
import type { ModerationExpiryWorkerSummary } from "@/server/workers/moderation-expiry-worker";

function summary(overrides: Partial<ModerationExpiryWorkerSummary> = {}): ModerationExpiryWorkerSummary {
  return {
    state: "SUCCEEDED", leaseAcquired: true, actionsProcessed: 1, restored: 1, superseded: 0,
    appealsMooted: 0, failed: 0, continuationRequired: false, errors: new Map(), ...overrides,
  };
}

describe("moderation expiry one-shot command", () => {
  it("accepts only bounded one-shot batch limits", () => {
    expect(parseModerationExpiryArguments([])).toEqual({ maxActions: 50 });
    expect(parseModerationExpiryArguments(["--limit=100"])).toEqual({ maxActions: 100 });
    for (const args of [["--limit=0"], ["--limit=101"], ["--limit=1", "--limit=2"], ["--unknown=1"]]) {
      expect(() => parseModerationExpiryArguments(args)).toThrow(/usage/i);
    }
  });

  it("fails on lease loss, apply failures, or overdue continuation while healthy overlap is zero", () => {
    expect(moderationExpiryExitCode(summary())).toBe(0);
    expect(moderationExpiryExitCode(summary({ state: "OVERLAP", leaseAcquired: false }))).toBe(0);
    expect(moderationExpiryExitCode(summary({ state: "INTERRUPTED" }))).toBe(1);
    expect(moderationExpiryExitCode(summary({ failed: 1 }))).toBe(1);
    expect(moderationExpiryExitCode(summary({ continuationRequired: true }))).toBe(1);
  });
});
