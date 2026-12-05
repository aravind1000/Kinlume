import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error("Notification preference tests require the disposable loopback nexus_test database.");
  }
}

describe.skipIf(!databaseUrl)("durable notification preferences", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let preferences: typeof import("@/server/services/notification-preference-service");
  let tokens: typeof import("@/server/services/notification-unsubscribe-token");
  const marker = crypto.randomUUID();
  const userIds: string[] = [];

  async function createUser(legacy: Record<string, unknown> = {}) {
    const sequence = userIds.length + 1;
    const user = await prisma.user.create({
      data: {
        email: `notification-preferences-${marker}-${sequence}@example.test`,
        referralCode: `notification-preferences-${marker}-${sequence}`,
        profile: { create: { firstName: "Preference", lastName: "Test", timezone: "Asia/Kolkata" } },
        notificationSetting: { create: legacy },
      },
    });
    userIds.push(user.id);
    return user;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    preferences = await import("@/server/services/notification-preference-service");
    tokens = await import("@/server/services/notification-unsubscribe-token");
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("migrates a legacy row exactly once under concurrent reads", async () => {
    const user = await createUser({
      emailEnabled: false,
      newMatches: false,
      connectionRequests: false,
      messages: true,
      opportunityMatches: false,
      circleActivity: true,
      eventReminders: true,
      aiRecommendations: true,
      quietHoursStart: 22,
      quietHoursEnd: 6,
    });

    const results = await Promise.all(
      Array.from({ length: 8 }, () => preferences.getNotificationPreferences(user.id, prisma)),
    );
    expect(new Set(results.map(({ revision }) => revision))).toEqual(new Set(["1"]));
    expect(results[0]).toMatchObject({
      globalEmailUnsubscribed: true,
      timezone: "Asia/Kolkata",
      timezoneSource: "PROFILE",
      quietHoursStartMinute: 1_320,
      quietHoursEndMinute: 360,
    });
    expect(results[0]?.categories).toHaveLength(9);
    expect(results[0]?.categories.find(({ category }) => category === "SECURITY")).toEqual({
      category: "SECURITY",
      mode: "IMMEDIATE",
      locked: true,
    });
    expect(results[0]?.categories.find(({ category }) => category === "RECOMMENDATIONS")?.mode).toBe("OFF");

    const state = await prisma.notificationPreferenceState.findUniqueOrThrow({
      where: { userId: user.id },
      include: { preferences: true },
    });
    expect(state).toMatchObject({ migrationVersion: 1, revision: 1n });
    expect(state.preferences).toHaveLength(9);
  });

  it("allows exactly one same-revision PATCH and dual-writes legacy compatibility fields", async () => {
    const user = await createUser();
    const initial = await preferences.getNotificationPreferences(user.id, prisma);
    const mutations = await Promise.allSettled([
      preferences.updateNotificationPreferences(user.id, {
        revision: initial.revision,
        globalEmailUnsubscribed: false,
        quietHoursStartMinute: 22 * 60 + 30,
        quietHoursEndMinute: 6 * 60 + 15,
        categories: [{ category: "MESSAGES", mode: "DAILY" }],
      }, prisma),
      preferences.updateNotificationPreferences(user.id, {
        revision: initial.revision,
        categories: [{ category: "MESSAGES", mode: "WEEKLY" }],
      }, prisma),
    ]);

    expect(mutations.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const rejected = mutations.find(({ status }) => status === "rejected");
    expect(rejected).toMatchObject({ status: "rejected", reason: { status: 409, code: "CONFLICT" } });

    const current = await preferences.getNotificationPreferences(user.id, prisma);
    expect(current.revision).toBe("2");
    expect(["DAILY", "WEEKLY"]).toContain(current.categories.find(({ category }) => category === "MESSAGES")?.mode);
    const legacy = await prisma.notificationSetting.findUniqueOrThrow({ where: { userId: user.id } });
    expect(legacy).toMatchObject({
      emailEnabled: true,
      messages: true,
      quietHoursStart: current.quietHoursStartMinute === null ? null : 22,
      quietHoursEnd: current.quietHoursEndMinute === null ? null : 7,
    });
  });

  it("rejects replay and concurrent unsubscribe while preserving essential email", async () => {
    const user = await createUser();
    const initial = await preferences.getNotificationPreferences(user.id, prisma);
    const now = new Date();
    const token = await tokens.createNotificationUnsubscribeToken({
      userId: user.id,
      scope: { kind: "CATEGORY", category: "OPPORTUNITIES" },
      revision: BigInt(initial.revision),
      issuedAt: new Date(now.getTime() - 1_000),
      expiresAt: new Date(now.getTime() + 60_000),
    });

    const results = await Promise.allSettled([
      preferences.unsubscribeNotificationEmail(token, prisma),
      preferences.unsubscribeNotificationEmail(token, prisma),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.find(({ status }) => status === "rejected")).toMatchObject({
      status: "rejected",
      reason: { status: 400, code: "BAD_REQUEST" },
    });
    await expect(preferences.unsubscribeNotificationEmail(token, prisma)).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
    });

    const afterCategory = await preferences.getNotificationPreferences(user.id, prisma);
    expect(afterCategory.revision).toBe("2");
    expect(afterCategory.categories.find(({ category }) => category === "OPPORTUNITIES")?.mode).toBe("OFF");
    expect(afterCategory.categories.find(({ category }) => category === "SECURITY")?.mode).toBe("IMMEDIATE");
    expect((await prisma.notificationSetting.findUniqueOrThrow({ where: { userId: user.id } })).opportunityMatches).toBe(false);

    const globalToken = await tokens.createNotificationUnsubscribeToken({
      userId: user.id,
      scope: { kind: "GLOBAL" },
      revision: BigInt(afterCategory.revision),
      issuedAt: new Date(now.getTime() - 1_000),
      expiresAt: new Date(now.getTime() + 60_000),
    });
    await expect(preferences.unsubscribeNotificationEmail(globalToken, prisma)).resolves.toEqual({ accepted: true });
    const final = await preferences.getNotificationPreferences(user.id, prisma);
    expect(final).toMatchObject({ revision: "3", globalEmailUnsubscribed: true });
    expect((await prisma.notificationSetting.findUniqueOrThrow({ where: { userId: user.id } })).emailEnabled).toBe(false);
  });
});
