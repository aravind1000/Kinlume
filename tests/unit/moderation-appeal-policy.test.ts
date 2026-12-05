import { describe, expect, it } from "vitest";
import {
  assertAppealCanBeResolved,
  assertAppealEligibility,
  createSafeAppealReceipt,
} from "@/server/services/appeal-service";

const now = new Date("2026-09-30T12:00:00.000Z");

describe("moderation appeal policy", () => {
  it.each(["SUSPEND", "BAN", "REMOVE_CONTENT"] as const)("permits an in-window %s appeal", (type) => {
    expect(() => assertAppealEligibility({
      type,
      effective: true,
      appealWindowEndsAt: new Date(now.getTime() + 1),
      targetUserId: "member_1",
    }, "member_1", now)).not.toThrow();
  });

  it("rejects expired, ineligible, reversed, and wrong-owner actions without disclosing details", () => {
    const cases = [
      { type: "WARN", effective: true, appealWindowEndsAt: new Date(now.getTime() + 1), targetUserId: "member_1" },
      { type: "SUSPEND", effective: true, appealWindowEndsAt: now, targetUserId: "member_1" },
      { type: "SUSPEND", effective: false, appealWindowEndsAt: new Date(now.getTime() + 1), targetUserId: "member_1" },
      { type: "SUSPEND", effective: true, appealWindowEndsAt: new Date(now.getTime() + 1), targetUserId: "member_2" },
    ];
    for (const action of cases) {
      expect(() => assertAppealEligibility(action, "member_1", now)).toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    }
  });

  it("enforces separation of duty and admin-only ban appeals", () => {
    expect(() => assertAppealCanBeResolved({ actionType: "SUSPEND", actionActorId: "moderator_1", targetRole: "USER" }, {
      userId: "moderator_1", role: "MODERATOR",
    })).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertAppealCanBeResolved({ actionType: "BAN", actionActorId: "admin_1", targetRole: "USER" }, {
      userId: "moderator_2", role: "MODERATOR",
    })).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(() => assertAppealCanBeResolved({ actionType: "SUSPEND", actionActorId: "admin_1", targetRole: "USER" }, {
      userId: "moderator_2", role: "MODERATOR",
    })).not.toThrow();
  });

  it("creates opaque safe receipts without embedding member or action IDs", () => {
    const receipt = createSafeAppealReceipt("member_1", "action_1", () => "fixed-random-material-that-is-long-enough");
    expect(receipt).toMatch(/^apr_[A-Za-z0-9_-]+$/);
    expect(receipt).not.toMatch(/member_1|action_1/);
  });
});
