import { describe, expect, it } from "vitest";
import { decideModerationExpiry } from "@/server/workers/moderation-expiry-worker";

const due = {
  id: "action_due",
  type: "SUSPEND" as const,
  createdAt: new Date("2026-09-01T00:00:00.000Z"),
  expiresAt: new Date("2026-09-30T00:00:00.000Z"),
  effective: true,
  expiryProcessedAt: null,
};

describe("moderation action expiry", () => {
  it("restores only a still-effective due suspension", () => {
    expect(decideModerationExpiry(due, [], new Date("2026-09-30T00:00:00.001Z"))).toEqual({
      kind: "RESTORE_ACCOUNT",
      reversalKey: "moderation-expiry:action_due",
    });
  });

  it.each(["BAN", "SUSPEND"] as const)("does not relax an account with a newer %s", (type) => {
    expect(decideModerationExpiry(due, [{
      id: "newer",
      type,
      createdAt: new Date("2026-09-15T00:00:00.000Z"),
      effective: true,
    }], new Date("2026-09-30T00:00:00.001Z"))).toEqual({ kind: "MARK_PROCESSED" });
  });

  it("skips actions that are not due, no longer effective, or already processed", () => {
    expect(decideModerationExpiry(due, [], new Date("2026-09-29T23:59:59.999Z"))).toEqual({ kind: "SKIP" });
    expect(decideModerationExpiry({ ...due, effective: false }, [], new Date("2026-10-01T00:00:00.000Z"))).toEqual({ kind: "SKIP" });
    expect(decideModerationExpiry({ ...due, expiryProcessedAt: new Date() }, [], new Date("2026-10-01T00:00:00.000Z"))).toEqual({ kind: "SKIP" });
  });
});
