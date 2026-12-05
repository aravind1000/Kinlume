// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const count = vi.fn();
  const groupBy = vi.fn();
  return {
    request: vi.fn(),
    referralCount: vi.fn(),
    db: {
      user: { count },
      match: { count },
      connection: { count },
      message: { count },
      opportunity: { count },
      opportunityApplication: { count },
      circle: { count },
      eventAttendee: { count },
      report: { count },
      analyticsEvent: { groupBy },
      conversation: { count },
      connectionFeedback: { groupBy },
      circlePost: { count },
      constellation: { count },
      aIRequest: { count },
      relationship: { findMany: vi.fn() },
      referral: { count: vi.fn() },
    },
  };
});

vi.mock("@/lib/db/prisma", () => ({ prisma: mocks.db }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { adminMetrics } from "@/server/services/admin-service";
import { AdminDashboard } from "@/components/nexus/admin-dashboard";

function metrics(referrals: { registered: number; onboarded: number; activated: number; rewarded: number; activationRate: number | null }) {
  return {
    users: { total: 50, newRegistrations: 8, onboardingCompletionRate: 80, dau: 12, wau: 30, mau: 45 },
    matching: { generated: 100, accepted: 40, acceptanceRate: 40, activeConnections: 35 },
    engagement: { messages: 500, opportunities: 20, applications: 30, circles: 10, eventRsvps: 40 },
    ai: { requests30d: 20, fallbacks30d: 1, fallbackRate: 5 },
    northStar: {},
    safety: { openReports: 2 },
    referrals,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const model of Object.values(mocks.db)) {
    for (const fn of Object.values(model)) {
      if (typeof fn === "function" && "mockResolvedValue" in fn) (fn as ReturnType<typeof vi.fn>).mockResolvedValue(0);
    }
  }
  mocks.db.analyticsEvent.groupBy.mockResolvedValue([]);
  mocks.db.connectionFeedback.groupBy.mockResolvedValue([]);
  mocks.db.relationship.findMany.mockResolvedValue([]);
});

afterEach(cleanup);

describe("admin referral aggregation", () => {
  it("counts cumulative non-cancelled milestones and derives activation rate from registered conversions", async () => {
    mocks.db.referral.count.mockResolvedValueOnce(8).mockResolvedValueOnce(7).mockResolvedValueOnce(5).mockResolvedValueOnce(3);
    const result = await adminMetrics();
    expect(result.referrals).toEqual({ registered: 8, onboarded: 7, activated: 5, rewarded: 3, activationRate: 62.5 });
    expect(mocks.db.referral.count).toHaveBeenCalledTimes(4);
    for (const [query] of mocks.db.referral.count.mock.calls) expect(query.where).toMatchObject({ status: { not: "CANCELLED" } });
    const rewardStage = { OR: [{ status: "REWARDED" }, { rewardedAt: { not: null } }] };
    const activationStage = { OR: [{ status: "ACTIVE" }, { activatedAt: { not: null } }, rewardStage] };
    const onboardingStage = { OR: [{ status: "ONBOARDED" }, { onboardedAt: { not: null } }, activationStage] };
    const registrationStage = { OR: [{ status: "REGISTERED" }, { registeredAt: { not: null } }, onboardingStage] };
    const attributed = { status: { not: "CANCELLED" } };
    const referralQueries = mocks.db.referral.count.mock.calls.map(([query]) => query.where);
    expect(referralQueries).toEqual([
      { ...attributed, ...registrationStage },
      { ...attributed, ...onboardingStage },
      { ...attributed, ...activationStage },
      { ...attributed, ...rewardStage },
    ]);
    expect(result.referrals).not.toHaveProperty("recentActivity");
    expect(result.referrals).not.toHaveProperty("email");
  });

  it("returns null activation rate when no registration denominator exists", async () => {
    mocks.db.referral.count.mockResolvedValue(0);
    expect((await adminMetrics()).referrals.activationRate).toBeNull();
  });
});

describe("admin referral funnel", () => {
  it("strictly adapts and renders aggregate stages without member details", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/admin/metrics") return { ...metrics({ registered: 8, onboarded: 7, activated: 5, rewarded: 3, activationRate: 62.5 }), referralsPrivate: { email: "hidden@example.com" } };
      if (path.startsWith("/api/admin/users")) return { users: [] };
      if (path === "/api/admin/reports") return { reports: [] };
      return { user: { id: "admin" } };
    });
    render(<AdminDashboard />);
    const funnel = await screen.findByRole("region", { name: "Referral activation" });
    expect(within(funnel).getByText("Registered").nextElementSibling?.textContent).toContain("8");
    expect(within(funnel).getByText("Onboarded").nextElementSibling?.textContent).toContain("7");
    expect(within(funnel).getByText("First connection").nextElementSibling?.textContent).toContain("5");
    expect(within(funnel).getByText("Rewarded").nextElementSibling?.textContent).toContain("3");
    expect(within(funnel).getByText("62.5% activation")).toBeTruthy();
    expect(document.body.textContent).not.toContain("hidden@example.com");
  });

  it("renders an em dash instead of a fabricated zero percent when there are no registrations", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/admin/metrics") return metrics({ registered: 0, onboarded: 0, activated: 0, rewarded: 0, activationRate: null });
      if (path.startsWith("/api/admin/users")) return { users: [] };
      if (path === "/api/admin/reports") return { reports: [] };
      return { user: { id: "admin" } };
    });
    render(<AdminDashboard />);
    const funnel = await screen.findByRole("region", { name: "Referral activation" });
    expect(within(funnel).getByText("— activation")).toBeTruthy();
    expect(within(funnel).queryByText("0% activation")).toBeNull();
  });
});
