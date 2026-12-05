import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = Boolean(testUrl && process.env.DATABASE_URL === testUrl && new URL(testUrl).pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(testUrl).hostname));
if (testUrl && !guarded) throw new Error("Search/inbox tests require the isolated loopback nexus_test database");
const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").origin;
const marker = randomUUID().replaceAll("-", "");

describe.skipIf(!guarded)("Search and notification inbox persistence", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let search: typeof import("@/app/api/search/route");
  let inbox: typeof import("@/app/api/notifications/route");
  let token = "";
  const users: string[] = []; const projects: string[] = [];
  const notificationIds: string[] = [];
  let foreignId = "";
  function request(path: string, body?: unknown, authenticated = true) {
    return new NextRequest(`${origin}/api/${path}`, { method: body ? "PATCH" : "GET", headers: { origin, "content-type": "application/json", ...(authenticated ? { cookie: `nexus_session=${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  }
  const context = { params: Promise.resolve({}) };
  async function notifications(query = "") {
    const response = await inbox.GET(request(`notifications${query ? `?${query}` : ""}`), context);
    expect(response.status).toBe(200);
    return (await response.json()).data as { notifications: { id: string; readAt: string | null; title: string }[]; unreadCount: number; nextCursor: string | null };
  }
  async function lookup(query: string) {
    const response = await search.GET(request(`search?${query}`), context);
    expect(response.status).toBe(200);
    return (await response.json()).data as { people: { id: string; name: string; headline: string | null }[]; projects: { id: string }[]; pagination: { hasMore: boolean; page: number } };
  }
  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma")); search = await import("@/app/api/search/route"); inbox = await import("@/app/api/notifications/route");
    const sessions = await import("@/lib/auth/session");
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(documents).toHaveLength(2);
    for (const name of ["Viewer", "Alpha", "Beta", "Hidden"]) {
      const now = new Date();
      const user = await prisma.user.create({ data: {
        email: `search-inbox-${marker}-${name}@nexus.test`, referralCode: `SI-${marker}-${name}`,
        emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: name, lastName: marker, headline: name === "Hidden" ? `Secret-${marker}` : "Public design expertise" } },
        preference: { create: { defaultProfileVisibility: "PUBLIC" } },
        ...(name === "Hidden" ? { profilePrivacy: { create: [{ field: "name", visibility: "PRIVATE" }, { field: "headline", visibility: "PRIVATE" }] } } : {}),
        legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
      } });
      users.push(user.id);
    }
    token = await sessions.createSessionToken({ userId: users[0]!, role: "USER", emailVerified: true, onboardingCompleted: true }); await sessions.persistSession(users[0]!, token);
    for (let index = 0; index < 4; index++) {
      const item = await prisma.notification.create({ data: { userId: users[0]!, type: index < 3 ? "CONNECTION_REQUEST" : "SYSTEM", title: `Inbox ${index}`, body: "Private fixture notification", createdAt: new Date("2026-09-25T10:00:00.000Z") } });
      notificationIds.push(item.id);
    }
    foreignId = (await prisma.notification.create({ data: { userId: users[1]!, type: "MESSAGE", title: "Foreign inbox", body: "Never visible" } })).id;
    for (let index = 0; index < 3; index++) {
      const project = await prisma.project.create({ data: { creatorId: users[1]!, slug: `${marker}-${index}`, title: `${marker} design ${index}`, description: "A public project for search pagination", visibility: "PUBLIC" } }); projects.push(project.id);
    }
  }, 30_000);
  afterAll(async () => {
    if (!prisma) return;
    await prisma.project.deleteMany({ where: { id: { in: projects } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } }); await prisma.$disconnect();
  });

  it("paginates equal timestamps without duplicate rows and keeps the count global", async () => {
    const first = await notifications("category=connections&read=unread&limit=2");
    expect(first.notifications).toHaveLength(2); expect(first.unreadCount).toBe(4); expect(first.nextCursor).toBeTruthy();
    const second = await notifications(`category=connections&read=unread&limit=2&cursor=${first.nextCursor}`);
    expect(second.notifications).toHaveLength(1); expect(second.nextCursor).toBeNull();
    expect(new Set([...first.notifications, ...second.notifications].map(({ id }) => id)).size).toBe(3);
    expect([...first.notifications, ...second.notifications].map(({ id }) => id)).not.toContain(foreignId);
  });
  it("keeps legacy message notifications out of every bell read and mutation", async () => {
    const legacy = await prisma.notification.create({ data: { userId: users[0]!, type: "MESSAGE", title: "Legacy private message", body: "Belongs in Messages" } });
    try {
      const result = await notifications();
      expect(result.notifications.map(({ id }) => id)).not.toContain(legacy.id);
      expect(result.unreadCount).toBe(4);
      const mutation = await inbox.PATCH(request("notifications", { ids: [legacy.id] }), context);
      expect((await mutation.json()).data.updated).toBe(0);
      expect((await prisma.notification.findUniqueOrThrow({ where: { id: legacy.id } })).readAt).toBeNull();
      expect((await inbox.GET(request("notifications?category=messages"), context)).status).toBe(400);
    } finally { await prisma.notification.delete({ where: { id: legacy.id } }); }
  });
  it("persists individual read and unread actions, with correct UTC time and ownership", async () => {
    const start = Date.now();
    const read = await inbox.PATCH(request("notifications", { ids: [notificationIds[0], foreignId] }), context);
    expect((await read.json()).data.updated).toBe(1);
    const row = await prisma.notification.findUniqueOrThrow({ where: { id: notificationIds[0] } });
    expect(row.readAt!.getTime()).toBeGreaterThanOrEqual(start - 1000); expect(row.readAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect((await notifications("read=unread")).unreadCount).toBe(3);
    const unread = await inbox.PATCH(request("notifications", { ids: [notificationIds[0]], read: false }), context);
    expect((await unread.json()).data.updated).toBe(1); expect((await notifications()).unreadCount).toBe(4);
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: foreignId } })).readAt).toBeNull();
  });
  it("marks the entire owned inbox read regardless of visible page", async () => {
    const response = await inbox.PATCH(request("notifications", { all: true }), context);
    expect((await response.json()).data.updated).toBe(4);
    expect((await notifications("read=unread")).notifications).toEqual([]);
    expect((await notifications()).unreadCount).toBe(0);
  });
  it("rejects malformed filters, cursors and unsafe bulk unread mutations", async () => {
    for (const query of ["read=invalid", "category=__proto__", "cursor=not-json"])
      expect((await inbox.GET(request(`notifications?${query}`), context)).status).toBe(400);
    for (const body of [{ all: true, read: false }, { ids: [] }, { ids: [foreignId], unexpected: true }])
      expect((await inbox.PATCH(request("notifications", body), context)).status).toBe(422);
    expect((await inbox.GET(request("notifications", undefined, false), context)).status).toBe(401);
  });
  it("hides a moderated notification source without hiding unrelated sources of the same type", async () => {
    const blockedSource = `${marker}-removed`; const safeSource = `${marker}-safe`;
    const action = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType: "OPPORTUNITY", subjectId: blockedSource, reason: "Isolated notification visibility fixture" } });
    const restriction = await prisma.contentRestriction.create({ data: { subjectType: "OPPORTUNITY", subjectId: blockedSource, removalActionId: action.id } });
    const ids: string[] = [];
    try {
      for (const sourceId of [blockedSource, safeSource]) {
        await prisma.engagementEvent.create({ data: { recipientId: users[0]!, eventType: "OPPORTUNITY_MATCH", sourceType: "OPPORTUNITY", sourceId, idempotencyKey: sourceId, payload: {}, expiresAt: new Date(Date.now() + 60_000) } });
        ids.push((await prisma.notification.create({ data: { userId: users[0]!, type: "OPPORTUNITY_MATCH", idempotencyKey: sourceId, title: "Fixture source", body: "Source-specific moderation" } })).id);
      }
      expect((await notifications("category=opportunities")).notifications.map(({ id }) => id)).toEqual([ids[1]]);
      const result = await inbox.PATCH(request("notifications", { ids }), context);
      expect((await result.json()).data.updated).toBe(1);
      expect((await prisma.notification.findUniqueOrThrow({ where: { id: ids[0] } })).readAt).toBeNull();
    } finally {
      await prisma.notification.deleteMany({ where: { id: { in: ids } } });
      await prisma.engagementEvent.deleteMany({ where: { idempotencyKey: { in: [blockedSource, safeSource] } } });
      await prisma.contentRestriction.delete({ where: { id: restriction.id } }); await prisma.moderationAction.delete({ where: { id: action.id } });
    }
  });
  it("matches multiword public names without private-name or private-headline inference", async () => {
    expect((await lookup(`q=Alpha%20${marker}&type=people`)).people.map(({ id }) => id)).toEqual([users[1]]);
    expect((await lookup(`q=Hidden%20${marker}&type=people`)).people).toEqual([]);
    expect((await lookup(`q=Secret-${marker}&type=people`)).people).toEqual([]);
  });
  it("paginates scoped results using stable ordering with no unrelated result groups", async () => {
    const first = await lookup(`q=${marker}%20design&type=projects&limit=2`);
    const second = await lookup(`q=${marker}%20design&type=projects&limit=2&page=2`);
    expect(first.projects).toHaveLength(2); expect(first.pagination).toEqual({ hasMore: true, page: 1 }); expect(first.people).toEqual([]);
    expect(second.projects).toHaveLength(1); expect(second.pagination).toEqual({ hasMore: false, page: 2 });
    expect(new Set([...first.projects, ...second.projects].map(({ id }) => id)).size).toBe(3);
  });
  it("excludes blocked people and rejects invalid searches before plan usage", async () => {
    const block = await prisma.block.create({ data: { blockerId: users[0]!, blockedId: users[1]! } });
    try { expect((await lookup(`q=Alpha%20${marker}&type=people`)).people).toEqual([]); }
    finally { await prisma.block.delete({ where: { id: block.id } }); }
    const before = await prisma.usageRecord.findMany({ where: { userId: users[0]!, type: "ADVANCED_SEARCH" } });
    for (const params of ["q=x", `q=${"x".repeat(161)}`, "q=design&type=private", "q=design&page=2.2", "q=design&page=101"])
      expect((await search.GET(request(`search?${params}`), context)).status).toBe(400);
    expect(await prisma.usageRecord.findMany({ where: { userId: users[0]!, type: "ADVANCED_SEARCH" } })).toEqual(before);
    expect((await search.GET(request("search?q=design", undefined, false), context)).status).toBe(401);
  });
});
