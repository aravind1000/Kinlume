import { describe, expect, it } from "vitest";
import { projectModerationReviewSummary } from "@/server/services/moderation-review-service";

describe("moderation review privacy projection", () => {
  it("exposes an opaque case summary without subject id, evidence, labels, or identities", () => {
    const result = projectModerationReviewSummary({
      id: "review-1",
      subjectType: "MESSAGE",
      status: "OPEN",
      assignedToId: null,
      claimedAt: null,
      createdAt: new Date("2026-09-30T00:00:00.000Z"),
      updatedAt: new Date("2026-09-30T00:00:00.000Z"),
      check: { surface: "message", decision: "FLAG", confidence: 0.9 },
      report: null,
    }, "moderator-1");
    expect(Object.keys(result).sort()).toEqual([
      "caseId", "claimed", "claimedAt", "claimedByYou", "confidence", "createdAt", "reportCategory", "status", "subjectType", "surface", "trigger", "updatedAt",
    ]);
    expect(JSON.stringify(result)).not.toMatch(/subjectId|evidence|labels|provider|reporter|assignedToId|moderator-1/);
  });
});
