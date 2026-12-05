import { describe, expect, it } from "vitest";
import { projectAdminReportSummary, projectAdminUserSummary } from "@/server/services/admin-service";

describe("minimized administrator projections", () => {
  it("does not expose email or the full profile in user queue rows", () => {
    const value = projectAdminUserSummary({
      id: "user_1",
      email: "private@example.com",
      role: "USER",
      status: "ACTIVE",
      onboardingCompleted: true,
      planCode: "FREE",
      createdAt: new Date("2026-09-01T00:00:00.000Z"),
      lastActiveAt: new Date("2026-09-30T00:00:00.000Z"),
      profile: { firstName: "Asha", lastName: "Rao", headline: "Builder", bio: "private biography", locationLabel: "Bengaluru" },
      _count: { receivedReports: 2 },
    });
    expect(value).toMatchObject({ id: "user_1", displayName: "Asha R.", headline: "Builder", reportCount: 2 });
    expect(JSON.stringify(value)).not.toMatch(/private@example|private biography|Bengaluru/i);
  });

  it("hides reporter identity, raw details, evidence, provider data, and unrelated actions from report summaries", () => {
    const value = projectAdminReportSummary({
      id: "report_1",
      reporterId: "reporter_1",
      targetType: "MESSAGE",
      targetId: "message_1",
      reason: "HARASSMENT",
      details: "raw private report details",
      evidence: { providerPayload: "secret" },
      status: "OPEN",
      createdAt: new Date("2026-09-30T00:00:00.000Z"),
      reportedUser: { id: "user_1", role: "USER", status: "ACTIVE", profile: { firstName: "Asha", lastName: "Rao", headline: "Builder" } },
      actions: [{ id: "unrelated_action", metadata: { labels: ["internal"] } }],
    });
    expect(value).toMatchObject({ id: "report_1", targetType: "MESSAGE", reason: "HARASSMENT", status: "OPEN" });
    expect(JSON.stringify(value)).not.toMatch(/reporter_1|raw private|providerPayload|unrelated_action|internal/i);
  });
});
