import { describe, expect, it } from "vitest";
import {
  accountStatusFromEffectiveActions,
  mapReportTargetToSubject,
  restorationTypeForAction,
} from "@/server/services/moderation-admin-service";

describe("human moderation action policy", () => {
  it("projects ban above suspension and never revives a deleted account", () => {
    expect(accountStatusFromEffectiveActions("ACTIVE", [{ type: "SUSPEND" }])).toBe("SUSPENDED");
    expect(accountStatusFromEffectiveActions("SUSPENDED", [{ type: "SUSPEND" }, { type: "BAN" }])).toBe("BANNED");
    expect(accountStatusFromEffectiveActions("BANNED", [])).toBe("ACTIVE");
    expect(accountStatusFromEffectiveActions("DELETED", [])).toBe("DELETED");
  });

  it("distinguishes account restoration from exact content restoration", () => {
    expect(restorationTypeForAction("SUSPEND")).toBe("RESTORE_ACCOUNT");
    expect(restorationTypeForAction("BAN")).toBe("RESTORE_ACCOUNT");
    expect(restorationTypeForAction("REMOVE_CONTENT")).toBe("RESTORE_CONTENT");
    expect(() => restorationTypeForAction("WARN")).toThrow(/not reversible/i);
  });

  it("maps only supported report targets to typed restriction subjects", () => {
    expect(mapReportTargetToSubject("MESSAGE", "message_1")).toEqual({ type: "MESSAGE", id: "message_1" });
    expect(mapReportTargetToSubject("OPPORTUNITY", "opportunity_1")).toEqual({ type: "OPPORTUNITY", id: "opportunity_1" });
    expect(mapReportTargetToSubject("EVENT", "event_1")).toEqual({ type: "EVENT", id: "event_1" });
    expect(mapReportTargetToSubject("CIRCLE_POST", "post_1")).toEqual({ type: "CIRCLE_POST", id: "post_1" });
    expect(mapReportTargetToSubject("CIRCLE_COMMENT", "comment_1")).toEqual({ type: "CIRCLE_COMMENT", id: "comment_1" });
    expect(() => mapReportTargetToSubject("USER", "user_1")).toThrow(/content target/i);
  });
});
