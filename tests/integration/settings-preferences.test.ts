import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import type { NotificationPreferenceDto } from "@/server/services/notification-preference-service";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = (() => {
  if (!testDatabaseUrl || process.env.DATABASE_URL !== testDatabaseUrl) return false;
  try {
    const url = new URL(testDatabaseUrl); const query = [...url.searchParams];
    return ["postgres:", "postgresql:"].includes(url.protocol)
      && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.pathname === "/nexus_test"
      && (query.length === 0 || (query.length === 1 && query[0]![0] === "schema" && query[0]![1] === "public"));
  } catch { return false; }
})();
if (testDatabaseUrl && !guarded) throw new Error("Settings integration requires exactly the opted-in loopback nexus_test database.");

type Actor = "owner" | "connected" | "stranger";
type OwnProfile = { id: string; discoverable: boolean; discoveryMode: string; preference: Record<string, unknown>; profilePrivacy: { field: string; visibility: string }[]; profile: Record<string, unknown> };
type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

describe.skipIf(!guarded)("Settings preferences persist and govern real API projections", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let me: typeof import("@/app/api/me/route");
  let profile: typeof import("@/app/api/profile/[id]/route");
  let connections: typeof import("@/app/api/connections/route");
  let presence: typeof import("@/app/api/presence/route");
  let notifications: typeof import("@/app/api/notification-settings/route");
  const marker = `settings-preferences-${randomUUID()}`; const userIds: string[] = []; const goalIds: string[] = []; const moderationIds: string[] = []; const reversalIds: string[] = [];
  const actors = {} as Record<Actor, { id: string; token: string }>;
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;
  const defaultPreferences = {
    messagingPermission: "CONNECTIONS" as const, presenceVisibility: "NOBODY" as const, anonymousIntroductions: false,
    defaultProfileVisibility: "PUBLIC" as const, locationVisibility: "PUBLIC" as const,
    defaultGoalVisibility: "MATCHING_ONLY" as const, defaultNeedVisibility: "PRIVATE" as const, defaultOfferVisibility: "CONNECTIONS_ONLY" as const,
  };

  function request(actor: Actor | null, method: string, path: string, body?: unknown, requestOrigin = origin) {
    return new NextRequest(new URL(path, origin), { method, headers: { origin: requestOrigin, "content-type": "application/json", ...(actor ? { cookie: `nexus_session=${actors[actor].token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  function invoke(handler: Handler, actor: Actor | null, method: string, path: string, body?: unknown, requestOrigin = origin) {
    return handler(request(actor, method, path, body, requestOrigin), { params: Promise.resolve({}) });
  }
  async function success<T>(response: Response, expectedStatus = 200): Promise<T> {
    const envelope = await response.json() as { data: T; error?: { code: string; message: string } };
    expect(response.status, JSON.stringify(envelope.error)).toBe(expectedStatus); return envelope.data;
  }
  async function patch(body: unknown) { return (await success<{ user: OwnProfile }>(await invoke(me.PATCH, "owner", "PATCH", "/api/me", body))).user; }
  async function own(actor: Actor = "owner") { return (await success<{ user: OwnProfile }>(await invoke(me.GET, actor, "GET", "/api/me"))).user; }
  async function visible(actor: Actor) {
    return profile.GET(request(actor, "GET", `/api/profile/${actors.owner.id}`), { params: Promise.resolve({ id: actors.owner.id }) });
  }
  async function online(actor: Actor) {
    return success<{ onlineUserIds: string[] }>(await invoke(presence.GET, actor, "GET", `/api/presence?userId=${actors.owner.id}`));
  }
  async function requestConnection() {
    return invoke(connections.POST, "stranger", "POST", "/api/connections", { receiverId: actors.owner.id, relationshipType: "COLLABORATION", reason: "Explore a useful accessible learning collaboration" });
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma")); me = await import("@/app/api/me/route"); profile = await import("@/app/api/profile/[id]/route");
    connections = await import("@/app/api/connections/route"); presence = await import("@/app/api/presence/route"); notifications = await import("@/app/api/notification-settings/route");
    const sessions = await import("@/lib/auth/session"); const now = new Date();
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } }); expect(documents).toHaveLength(2);
    for (const actor of ["owner", "connected", "stranger"] as const) {
      const user = await prisma.user.create({ data: {
        email: `${marker}-${actor}@nexus.test`, referralCode: `${marker}-${actor}`, status: "ACTIVE", emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: actor, lastName: "Settings fixture", headline: "Accessible product collaboration", bio: "Private planning details", city: "Bengaluru", country: "India", timezone: "Asia/Kolkata" } },
        preference: { create: defaultPreferences }, profilePrivacy: { create: [{ field: "location", visibility: "PRIVATE" }, { field: "bio", visibility: "PRIVATE" }, { field: "name", visibility: "PUBLIC" }] },
        notificationSetting: { create: {} }, legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
      } }); userIds.push(user.id);
      const token = await sessions.createSessionToken({ userId: user.id, role: "USER", emailVerified: true, onboardingCompleted: true }); await sessions.persistSession(user.id, token); actors[actor] = { id: user.id, token };
    }
    await prisma.connection.create({ data: { userAId: actors.owner.id, userBId: actors.connected.id, status: "ACTIVE", relationshipType: "COLLABORATION" } });
    const goal = await prisma.goal.create({ data: { name: `${marker} private existing goal`, slug: marker, category: "Collaboration" } }); goalIds.push(goal.id);
    await prisma.userGoal.create({ data: { userId: actors.owner.id, goalId: goal.id, visibility: "PRIVATE" } });
  }, 30_000);

  beforeEach(async () => {
    await prisma.contentRestriction.deleteMany({ where: { removalActionId: { in: moderationIds } } });
    await prisma.user.update({ where: { id: actors.owner.id }, data: { discoveryMode: "HIDDEN", discoverable: true } });
    await prisma.userPreference.update({ where: { userId: actors.owner.id }, data: defaultPreferences });
    await prisma.profileFieldPrivacy.update({ where: { userId_field: { userId: actors.owner.id, field: "location" } }, data: { visibility: "PRIVATE" } });
    await prisma.connectionRequest.deleteMany({ where: { senderId: actors.stranger.id, receiverId: actors.owner.id } });
    await prisma.block.deleteMany({ where: { blockerId: { in: userIds }, blockedId: { in: userIds } } });
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await prisma.contentRestriction.deleteMany({ where: { removalActionId: { in: moderationIds } } });
      await prisma.moderationAction.deleteMany({ where: { id: { in: reversalIds } } });
      await prisma.moderationAction.deleteMany({ where: { id: { in: moderationIds } } });
      await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: userIds } }, { targetUserId: { in: userIds } }] } });
      await prisma.analyticsEvent.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.aIRequest.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }); await prisma.goal.deleteMany({ where: { id: { in: goalIds } } });
    } finally { await prisma.$disconnect(); }
  }, 30_000);

  it("requires authentication and rejects cross-origin settings mutations without changing persisted preferences", async () => {
    expect((await invoke(me.GET, null, "GET", "/api/me")).status).toBe(401);
    const response = await invoke(me.PATCH, "owner", "PATCH", "/api/me", { discoverable: false }, "https://untrusted.example");
    expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: { code: "BAD_REQUEST" } });
    expect(await own()).toMatchObject({ discoverable: true, discoveryMode: "HIDDEN" });
  });

  it("patches only the current owner and preserves HIDDEN, CONNECTIONS and explicit private location on unrelated changes", async () => {
    const strangerBefore = await own("stranger");
    const saved = await patch({ preferences: { anonymousIntroductions: true } });
    expect(saved).toMatchObject({ id: actors.owner.id, discoverable: true, discoveryMode: "HIDDEN", preference: { ...defaultPreferences, anonymousIntroductions: true } });
    expect(saved.profilePrivacy).toContainEqual(expect.objectContaining({ field: "location", visibility: "PRIVATE" }));
    expect((await own("stranger")).preference).toEqual(strangerBefore.preference);
    const invalid = await invoke(me.PATCH, "owner", "PATCH", "/api/me", { userId: actors.stranger.id, preferences: { anonymousIntroductions: false } });
    expect(invalid.status).toBe(422); expect((await own()).preference.anonymousIntroductions).toBe(true);
  });

  it("rejects unknown enum values atomically", async () => {
    const response = await invoke(me.PATCH, "owner", "PATCH", "/api/me", { discoveryMode: "VISIBLE", preferences: { messagingPermission: "EVERYONE", presenceVisibility: "PUBLIC" } });
    expect(response.status).toBe(422); expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    expect(await own()).toMatchObject({ discoveryMode: "HIDDEN", preference: defaultPreferences });
  });

  it("retains independent discovery states and denies hidden or opted-out profiles to strangers", async () => {
    expect((await visible("stranger")).status).toBe(404);
    expect((await visible("connected")).status).toBe(200);
    await patch({ discoveryMode: "OPTED_OUT", discoverable: false });
    expect((await visible("stranger")).status).toBe(404); expect((await visible("connected")).status).toBe(404);
    await patch({ discoveryMode: "VISIBLE", discoverable: true }); expect((await visible("stranger")).status).toBe(200);
    expect(await own()).toMatchObject({ discoveryMode: "VISIBLE", discoverable: true });
  });

  it("enforces the intersection of location settings and field-level privacy", async () => {
    await patch({ discoveryMode: "VISIBLE" });
    let projected = (await success<{ user: OwnProfile }>(await visible("stranger"))).user;
    expect(projected.profile).toMatchObject({ city: null, country: null, bio: null });
    await patch({ fieldPrivacy: { location: "PUBLIC" }, preferences: { locationVisibility: "CONNECTIONS_ONLY" } });
    projected = (await success<{ user: OwnProfile }>(await visible("stranger"))).user; expect(projected.profile.city).toBeNull();
    expect((await success<{ user: OwnProfile }>(await visible("connected"))).user.profile.city).toBe("Bengaluru");
    await patch({ preferences: { locationVisibility: "PUBLIC" } });
    expect((await success<{ user: OwnProfile }>(await visible("stranger"))).user.profile.city).toBe("Bengaluru");
    await patch({ fieldPrivacy: { location: "MATCHING_ONLY" } });
    expect((await success<{ user: OwnProfile }>(await visible("stranger"))).user.profile.city).toBeNull();
  });

  it("changes graph defaults without publishing an existing private goal or explicitly private profile fields", async () => {
    await patch({ discoveryMode: "VISIBLE", preferences: { defaultGoalVisibility: "PUBLIC", defaultNeedVisibility: "CONNECTIONS_ONLY", defaultOfferVisibility: "PUBLIC", defaultProfileVisibility: "PUBLIC" } });
    expect(await own()).toMatchObject({ preference: { defaultGoalVisibility: "PUBLIC", defaultNeedVisibility: "CONNECTIONS_ONLY", defaultOfferVisibility: "PUBLIC" } });
    expect(await prisma.userGoal.findFirst({ where: { userId: actors.owner.id, goalId: goalIds[0] } })).toMatchObject({ visibility: "PRIVATE" });
    const projected = (await success<{ user: { goals: unknown[]; profile: Record<string, unknown> } }>(await visible("stranger"))).user;
    expect(projected.goals).toEqual([]); expect(projected.profile.bio).toBeNull();
  });

  it("accepts real connection requests only after the member enables REQUESTS", async () => {
    await patch({ discoveryMode: "VISIBLE" }); expect((await requestConnection()).status).toBe(404);
    await patch({ preferences: { messagingPermission: "NOBODY" } }); expect((await requestConnection()).status).toBe(404);
    await patch({ preferences: { messagingPermission: "REQUESTS" } });
    const result = await success<{ request: { id: string; senderId: string; receiverId: string; status: string } }>(await requestConnection(), 201);
    expect(result.request).toMatchObject({ senderId: actors.stranger.id, receiverId: actors.owner.id, status: "PENDING" });
    const persisted = await prisma.connectionRequest.findUniqueOrThrow({ where: { id: result.request.id } });
    // Normalize Date objects to their JSON wire representation before exact comparison.
    expect(JSON.parse(JSON.stringify(persisted))).toEqual(result.request);
  });

  it("updates real presence projection immediately for NOBODY, CONNECTIONS and EVERYONE while honoring visibility and blocks", async () => {
    await success(await invoke(presence.POST, "owner", "POST", "/api/presence", {}));
    expect(await online("connected")).toEqual({ onlineUserIds: [] });
    await patch({ preferences: { presenceVisibility: "CONNECTIONS" } });
    expect(await online("connected")).toEqual({ onlineUserIds: [actors.owner.id] }); expect(await online("stranger")).toEqual({ onlineUserIds: [] });
    await patch({ preferences: { presenceVisibility: "EVERYONE" } }); expect(await online("stranger")).toEqual({ onlineUserIds: [] });
    await patch({ discoveryMode: "VISIBLE" }); expect(await online("stranger")).toEqual({ onlineUserIds: [actors.owner.id] });
    await patch({ preferences: { defaultProfileVisibility: "MATCHING_ONLY" } }); expect(await online("stranger")).toEqual({ onlineUserIds: [] });
    await patch({ preferences: { defaultProfileVisibility: "PUBLIC" } });
    await prisma.block.create({ data: { blockerId: actors.stranger.id, blockedId: actors.owner.id } }); expect(await online("stranger")).toEqual({ onlineUserIds: [] });
  });

  it("persists minute-precise email preferences and rejects stale revisions without overwriting the newer value", async () => {
    const baseline = (await success<{ settings: NotificationPreferenceDto }>(await invoke(notifications.GET, "owner", "GET", "/api/notification-settings"))).settings;
    const saved = (await success<{ settings: NotificationPreferenceDto }>(await invoke(notifications.PATCH, "owner", "PATCH", "/api/notification-settings", {
      revision: baseline.revision, globalEmailUnsubscribed: true, quietHoursStartMinute: 22 * 60 + 15, quietHoursEndMinute: 7 * 60 + 30,
      categories: [{ category: "CIRCLES", mode: "DAILY" }, { category: "MESSAGES", mode: "OFF" }],
    }))).settings;
    expect(saved).toMatchObject({ globalEmailUnsubscribed: true, quietHoursStartMinute: 1335, quietHoursEndMinute: 450, timezone: "Asia/Kolkata", timezoneSource: "PROFILE" });
    expect(saved.revision).not.toBe(baseline.revision); expect(saved.categories).toContainEqual({ category: "CIRCLES", mode: "DAILY", locked: false });
    const stale = await invoke(notifications.PATCH, "owner", "PATCH", "/api/notification-settings", { revision: baseline.revision, globalEmailUnsubscribed: false });
    expect(stale.status).toBe(409);
    expect((await success<{ settings: NotificationPreferenceDto }>(await invoke(notifications.GET, "owner", "GET", "/api/notification-settings"))).settings).toEqual(saved);
    const stranger = (await success<{ settings: NotificationPreferenceDto }>(await invoke(notifications.GET, "stranger", "GET", "/api/notification-settings"))).settings;
    expect(stranger.globalEmailUnsubscribed).toBe(false); expect(stranger.quietHoursStartMinute).toBeNull();
  });

  it("immediately removes moderated identities and viewers from otherwise-authorized presence snapshots", async () => {
    await patch({ discoveryMode: "VISIBLE", preferences: { presenceVisibility: "EVERYONE" } });
    await success(await invoke(presence.POST, "owner", "POST", "/api/presence", {}));
    expect(await online("stranger")).toEqual({ onlineUserIds: [actors.owner.id] });
    const ownerProfile = await prisma.profile.findUniqueOrThrow({ where: { userId: actors.owner.id }, select: { id: true } });
    for (const [subjectType, subjectId] of [["USER", actors.owner.id], ["PROFILE", ownerProfile.id], ["USER", actors.stranger.id]] as const) {
      const action = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType, subjectId, reason: "Disposable Settings presence regression" } }); moderationIds.push(action.id);
      const restriction = await prisma.contentRestriction.create({ data: { subjectType, subjectId, removalActionId: action.id } });
      expect(await online("stranger")).toEqual({ onlineUserIds: [] });
      const reversal = await prisma.$transaction(async (tx) => {
        const restored = await tx.moderationAction.create({ data: { type: "RESTORE_CONTENT", subjectType, subjectId, reversesActionId: action.id, reason: "Restore the exact disposable Settings presence restriction" } });
        await tx.moderationAction.update({ where: { id: action.id }, data: { effective: false } });
        await tx.contentRestriction.update({ where: { id: restriction.id }, data: { active: false, reversalActionId: restored.id, reversedAt: new Date() } });
        return restored;
      });
      reversalIds.push(reversal.id);
      expect(await online("stranger")).toEqual({ onlineUserIds: [actors.owner.id] });
    }
  });

  it("never permits disabling essential email or submitting only half of a quiet-hours range", async () => {
    const { settings } = await success<{ settings: NotificationPreferenceDto }>(await invoke(notifications.GET, "owner", "GET", "/api/notification-settings"));
    for (const changes of [{ categories: [{ category: "SECURITY", mode: "OFF" }] }, { categories: [{ category: "LEGAL", mode: "WEEKLY" }] }, { quietHoursStartMinute: 100 }]) {
      const rejected = await invoke(notifications.PATCH, "owner", "PATCH", "/api/notification-settings", { revision: settings.revision, ...changes }); expect(rejected.status).toBe(422);
    }
    expect((await success<{ settings: NotificationPreferenceDto }>(await invoke(notifications.GET, "owner", "GET", "/api/notification-settings"))).settings).toEqual(settings);
  });
});
