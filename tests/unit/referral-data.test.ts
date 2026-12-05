import { describe, expect, it } from "vitest";
import { formatReferralDate, parseReferralEmail, parseReferralInvitation, parseReferralOverview, referralActivitySummary, referralRewardLabel } from "@/components/nexus/referral-data";

const activity = {
  id: "row-one", status: "REWARDED", rewardType: "EXTRA_DISCOVERIES",
  createdAt: "2026-09-01T00:00:00.000Z", registeredAt: "2026-09-02T00:00:00.000Z",
  onboardedAt: "2026-09-03T00:00:00.000Z", activatedAt: "2026-09-04T00:00:00.000Z", rewardedAt: "2026-09-04T00:00:00.000Z",
};
function overview(overrides: Record<string, unknown> = {}) {
  return { code: "NEXUS-ASHA-001", url: "https://nexion.example/signup?ref=NEXUS-ASHA-001", count: 1, counts: { REWARDED: 1 }, milestones: { invited: 1, registered: 1, onboarded: 1, activated: 1, rewarded: 1 }, rewards: [{ type: "EXTRA_DISCOVERIES", count: 1 }], recentActivity: [activity], ...overrides };
}

describe("referral projection validation", () => {
  it("accepts canonical data and removes unexpected private projection fields", () => {
    const parsed = parseReferralOverview(overview({ invitedEmail: "private@example.com", recentActivity: [{ ...activity, recipient: { name: "Private member" }, invitedEmailHash: "private-hash" }] }));
    expect(parsed).not.toBeNull();
    expect(JSON.stringify(parsed)).not.toContain("private");
    expect(JSON.stringify(parsed)).not.toContain("Private member");
  });
  it("accepts seeded/imported history whose milestones predate row creation", () => {
    expect(parseReferralOverview(overview({ recentActivity: [{ ...activity, createdAt: "2026-10-01T00:00:00.000Z" }] }))).not.toBeNull();
  });
  it.each(["http://localhost:3000", "http://127.0.0.1:3100", "http://[::1]:3000", "https://nexion.example"]) ("supports a safe local/deployed URL %s", (origin) => {
    expect(parseReferralOverview(overview({ url: `${origin}/signup?ref=NEXUS-ASHA-001` }))).not.toBeNull();
  });
  it.each([
    "javascript:alert(1)", "data:text/plain,hello", "http://nexion.example/signup?ref=NEXUS-ASHA-001",
    "https://user:pass@nexion.example/signup?ref=NEXUS-ASHA-001", "https://nexion.example/signup?ref=wrong",
    "https://nexion.example/signup?ref=NEXUS-ASHA-001&redirect=https://evil.example", "https://nexion.example/signup?ref=NEXUS-ASHA-001&ref=NEXUS-ASHA-001",
    "https://nexion.example/signup?ref=NEXUS-ASHA-001#private", "https://nexion.example/login?ref=NEXUS-ASHA-001", "//nexion.example/signup?ref=NEXUS-ASHA-001", "not a url",
  ])("rejects unsafe or inconsistent sharing URL %s", (url) => {
    expect(parseReferralOverview(overview({ url }))).toBeNull();
  });
  it.each([
    { count: -1 }, { count: 1.5 }, { count: Number.MAX_SAFE_INTEGER + 1 }, { count: "1" }, { counts: { CANCELLED: 1 } },
    { counts: { REWARDED: 2 } }, { counts: {} }, { code: "bad code" }, { code: "A".repeat(33) },
    { milestones: { invited: 0, registered: 1, onboarded: 1, activated: 1, rewarded: 1 } },
    { milestones: { invited: 1, registered: 0, onboarded: 1, activated: 1, rewarded: 1 } },
    { rewards: [{ type: "EXTRA_DISCOVERIES", count: -1 }] },
    { rewards: [{ type: "EXTRA_DISCOVERIES", count: 1 }, { type: "EXTRA_DISCOVERIES", count: 1 }] },
    { recentActivity: [activity, activity] },
    { recentActivity: [{ ...activity, status: "CANCELLED" }] },
    { recentActivity: [{ ...activity, id: "" }] },
    { recentActivity: [{ ...activity, createdAt: "tomorrow" }] },
    { recentActivity: [{ ...activity, registeredAt: undefined }] },
    { recentActivity: [{ ...activity, rewardType: { internal: true } }] },
    { recentActivity: Array.from({ length: 11 }, (_, index) => ({ ...activity, id: `row-${index}` })) },
  ])("rejects malformed required counts or anonymous records %j", (overrides) => {
    expect(parseReferralOverview(overview(overrides))).toBeNull();
  });
  it("accepts an empty account without inventing rewards or milestones", () => {
    expect(parseReferralOverview(overview({ count: 0, counts: {}, milestones: { invited: 0, registered: 0, onboarded: 0, activated: 0, rewarded: 0 }, rewards: [], recentActivity: [] }))).not.toBeNull();
  });
  it.each([null, undefined, {}, [], "value"]) ("rejects a missing or malformed root %j", (payload) => {
    expect(parseReferralOverview(payload)).toBeNull();
  });
});

describe("referral invitation response and input", () => {
  it("accepts only the non-enumerating invitation acknowledgment", () => {
    expect(parseReferralInvitation({ referral: { id: "opaque", status: "INVITED" } })).toBe(true);
  });
  it.each([null, {}, { referral: {} }, { referral: { id: "", status: "INVITED" } }, { referral: { id: "id", status: "CANCELLED" } }, { referral: { id: "id", status: "REGISTERED" } }])("rejects a malformed invitation acknowledgment %j", (payload) => {
    expect(parseReferralInvitation(payload)).toBe(false);
  });
  it("normalizes email before submission", () => {
    expect(parseReferralEmail("  Asha.Rao@EXAMPLE.COM ")).toBe("asha.rao@example.com");
  });
  it.each(["", "plain-name", "@example.com", "person@", "a b@example.com", `${"a".repeat(250)}@example.com`])("rejects invalid/oversized invitation email %s", (email) => {
    expect(parseReferralEmail(email)).toBeNull();
  });
});

describe("referral presentation truth", () => {
  it("formats a stable UTC date", () => {
    expect(formatReferralDate("2026-09-30T23:30:00-08:00")).toBe("Oct 1, 2026");
  });
  it.each([
    ["EXTRA_DISCOVERIES", "Extra daily discoveries"], ["EXTRA_AI_USAGE", "Extra AI queries"],
    ["PRO_TRIAL", "Kinlume Pro trial"], ["internal-reward", "Product reward"],
  ])("uses a safe label for %s", (type, label) => {
    expect(referralRewardLabel(type)).toBe(label);
  });
  it("uses recorded milestones and does not claim invitation delivery", () => {
    const parsed = parseReferralOverview(overview())!;
    expect(referralActivitySummary(parsed.recentActivity[0]!)).toEqual({ title: "Reward earned", date: activity.rewardedAt });
    const base = { ...parsed.recentActivity[0]!, rewardedAt: null, activatedAt: null, onboardedAt: null, registeredAt: null };
    expect(referralActivitySummary(base)).toEqual({ title: "Invitation recorded", date: activity.createdAt });
    expect(referralActivitySummary({ ...base, registeredAt: activity.registeredAt }).title).toBe("Joined Kinlume");
    expect(referralActivitySummary({ ...base, onboardedAt: activity.onboardedAt }).title).toBe("Profile completed");
    expect(referralActivitySummary({ ...base, activatedAt: activity.activatedAt }).title).toBe("First connection completed");
  });
});
