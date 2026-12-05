import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = Boolean(testDatabaseUrl && process.env.DATABASE_URL === testDatabaseUrl && new URL(testDatabaseUrl).pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(testDatabaseUrl).hostname));
if (testDatabaseUrl && !guarded) throw new Error("Events integration requires the exact opted-in loopback nexus_test database.");

type Actor = "owner" | "confirmed" | "leaving" | "next" | "outsider";
type Page = { events: { id: string; availableSpots: number | null; isFull: boolean; _count: { attendees: number } }[]; nextCursor: string | null };

describe.skipIf(!guarded)("Events directory pagination and audience persistence", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let community: typeof import("@/server/services/community-service");
  let route: typeof import("@/app/api/events/route");
  const marker = `events-backend-${randomUUID()}`;
  const actors = {} as Record<Actor, { id: string; token: string }>;
  const userIds: string[] = [];
  const eventIds: string[] = [];
  const circleIds: string[] = [];
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;
  const future = () => new Date(Date.now() + 7 * 86_400_000);

  async function directory(actor: Actor, values: Record<string, string>, expectedStatus = 200) {
    const response = await route.GET(new NextRequest(`${origin}/api/events?${new URLSearchParams(values)}`, { headers: { cookie: `nexus_session=${actors[actor].token}` } }), { params: Promise.resolve({}) });
    const envelope = await response.json() as { data: Page; error?: { code: string; message: string } };
    expect(response.status, JSON.stringify(envelope.error)).toBe(expectedStatus);
    return envelope;
  }
  async function privateEvent(label: string) {
    const circle = await community.createCircle(actors.owner.id, { name: `Event circle ${randomUUID().slice(0, 8)}`, description: "A private community for testing event access and meaningful gatherings.", rules: "Be constructive and protect private member information.", category: "Engineering", visibility: "INVITE_ONLY", tags: [] });
    circleIds.push(circle.id);
    await prisma.circleMember.createMany({ data: (["confirmed", "leaving", "next"] as const).map((actor) => ({ circleId: circle.id, userId: actors[actor].id, status: "ACTIVE" as const, role: "MEMBER" as const })) });
    await prisma.circle.update({ where: { id: circle.id }, data: { memberCount: 4 } });
    const event = await community.createEvent(actors.owner.id, { circleId: circle.id, title: `${marker} ${label}`, description: "A private workshop with a limited capacity and protected joining details.", startsAt: future().toISOString(), timezone: "UTC", mode: "ONLINE", capacity: 1, meetingUrl: "https://example.com/protected-event", tags: [] });
    eventIds.push(event.id);
    return { circle, event };
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    community = await import("@/server/services/community-service");
    route = await import("@/app/api/events/route");
    const sessions = await import("@/lib/auth/session");
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(documents).toHaveLength(2);
    const now = new Date();
    for (const actor of ["owner", "confirmed", "leaving", "next", "outsider"] as const) {
      const user = await prisma.user.create({ data: {
        email: `${marker}-${actor}@nexus.test`, referralCode: `${marker}-${actor}`, emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: actor, lastName: "Event fixture" } }, preference: { create: { defaultProfileVisibility: "PRIVATE" } },
        legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
      } });
      userIds.push(user.id);
      const token = await sessions.createSessionToken({ userId: user.id, role: "USER", emailVerified: true, onboardingCompleted: true });
      await sessions.persistSession(user.id, token);
      actors[actor] = { id: user.id, token };
    }
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.conversation.deleteMany({ where: { OR: [{ eventId: { in: eventIds } }, { circleId: { in: circleIds } }] } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.circle.deleteMany({ where: { id: { in: circleIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 30_000);

  it("paginates equal-time records exactly once and rejects cross-filter, cross-user and malformed API cursors", async () => {
    const startsAt = future();
    const ids = Array.from({ length: 5 }, (_, index) => `${marker}-equal-${index}`);
    eventIds.push(...ids);
    await prisma.event.createMany({ data: ids.map((id) => ({ id, slug: id, organizerId: actors.owner.id, title: `${marker} equal-time`, description: "A disposable event used to verify deterministic pagination.", startsAt, timezone: "UTC", mode: "ONLINE" as const, tags: ["PageTest"] })) });
    const first = (await directory("outsider", { q: `${marker} equal-time`, limit: "2" })).data;
    expect(first.events.map(({ id }) => id)).toEqual(ids.slice(0, 2));
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (await directory("outsider", { q: `${marker} equal-time`, limit: "2", cursor: first.nextCursor! })).data;
    const third = (await directory("outsider", { q: `${marker} equal-time`, limit: "2", cursor: second.nextCursor! })).data;
    expect([...first.events, ...second.events, ...third.events].map(({ id }) => id)).toEqual(ids);
    expect(third.nextCursor).toBeNull();
    await directory("outsider", { q: "changed", cursor: first.nextCursor! }, 400);
    await directory("confirmed", { q: `${marker} equal-time`, cursor: first.nextCursor! }, 400);
    await directory("outsider", { q: `${marker} equal-time`, cursor: `${first.nextCursor}x` }, 400);
    await directory("outsider", { view: "unknown" }, 422);
    await directory("outsider", { from: "2026-02-31" }, 422);
    const exactBoundary = (await directory("outsider", { q: `${marker} equal-time`, to: startsAt.toISOString() })).data;
    expect(exactBoundary.events).toHaveLength(0);
    expect(await community.listEvents(actors.outsider.id, 3, { q: `${marker} equal-time` })).toHaveLength(3);
  });

  it("hides private Circle events from outsiders and from members who leave", async () => {
    const { circle, event } = await privateEvent("visibility");
    expect((await directory("outsider", { q: event.title })).data.events).toEqual([]);
    await expect(community.getEvent(actors.outsider.id, event.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(community.rsvpEvent(actors.outsider.id, event.id, "RSVP")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await directory("leaving", { q: event.title })).data.events.map(({ id }) => id)).toEqual([event.id]);
    await community.leaveCircle(actors.leaving.id, circle.id);
    expect((await directory("leaving", { q: event.title })).data.events).toEqual([]);
    await expect(community.getEvent(actors.leaving.id, event.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(community.rsvpEvent(actors.leaving.id, event.id, "RSVP")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("skips a departed private-Circle member and promotes the next eligible waiting attendee", async () => {
    const { circle, event } = await privateEvent("promotion");
    await community.rsvpEvent(actors.confirmed.id, event.id, "RSVP");
    const departed = await community.rsvpEvent(actors.leaving.id, event.id, "RSVP");
    const eligible = await community.rsvpEvent(actors.next.id, event.id, "RSVP");
    expect(departed.status).toBe("WAITLISTED");
    expect(eligible.status).toBe("WAITLISTED");
    await prisma.eventAttendee.update({ where: { id: departed.id }, data: { createdAt: new Date(Date.now() - 20_000) } });
    await prisma.eventAttendee.update({ where: { id: eligible.id }, data: { createdAt: new Date(Date.now() - 10_000) } });
    // Reproduce legacy stale attendance to independently verify the promotion
    // query rejects an ineligible waiter even before lifecycle cleanup runs.
    await prisma.circleMember.update({ where: { circleId_userId: { circleId: circle.id, userId: actors.leaving.id } }, data: { status: "LEFT" } });
    await community.rsvpEvent(actors.confirmed.id, event.id, "CANCELLED");
    expect(await prisma.eventAttendee.findUnique({ where: { id: departed.id } })).toMatchObject({ status: "WAITLISTED" });
    expect(await prisma.eventAttendee.findUnique({ where: { id: eligible.id } })).toMatchObject({ status: "RSVP" });
    const promoted = await community.getEvent(actors.next.id, event.id);
    expect(promoted).toMatchObject({ viewerStatus: "RSVP", meetingUrl: "https://example.com/protected-event", availableSpots: 0, isFull: true });
    expect(await prisma.conversationParticipant.findUnique({ where: { conversationId_userId: { conversationId: promoted.conversation!.id, userId: actors.next.id } } })).toMatchObject({ status: "ACTIVE" });
    expect(await prisma.conversationParticipant.count({ where: { conversationId: promoted.conversation!.id, userId: actors.leaving.id, status: "ACTIVE" } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: actors.leaving.id, title: "Your event place is confirmed", actionUrl: `/events/${event.id}` } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: actors.next.id, title: "Your event place is confirmed", actionUrl: `/events/${event.id}` } })).toBe(1);
  });

  it("keeps real occupancy accurate while blocked attendee identities and counts remain hidden", async () => {
    const event = await community.createEvent(actors.owner.id, { title: `${marker} occupancy`, description: "A public event whose capacity must include privacy-hidden attendees.", startsAt: future().toISOString(), timezone: "UTC", mode: "ONLINE", capacity: 1, tags: [] });
    eventIds.push(event.id);
    await community.rsvpEvent(actors.confirmed.id, event.id, "RSVP");
    const block = await prisma.block.create({ data: { blockerId: actors.outsider.id, blockedId: actors.confirmed.id } });
    try {
      const detail = await community.getEvent(actors.outsider.id, event.id);
      expect(detail).toMatchObject({ attendees: [], _count: { attendees: 0 }, availableSpots: 0, isFull: true });
      expect((await directory("outsider", { q: event.title })).data.events[0]).toMatchObject({ _count: { attendees: 0 }, availableSpots: 0, isFull: true });
    } finally { await prisma.block.delete({ where: { id: block.id } }); }
  });

  it.each(["leave", "remove"] as const)("releases confirmed private seats and revokes past chats on member %s", async (operation) => {
    const { circle, event } = await privateEvent(`confirmed-${operation}`);
    await community.rsvpEvent(actors.confirmed.id, event.id, "RSVP");
    await community.rsvpEvent(actors.next.id, event.id, "RSVP");
    const futureChat = (await community.getEvent(actors.confirmed.id, event.id)).conversation!.id;
    const past = await community.createEvent(actors.owner.id, { circleId: circle.id, title: `${marker} past-${operation}`, description: "A prior private meeting whose chat must follow current community membership.", startsAt: future().toISOString(), timezone: "UTC", mode: "ONLINE", tags: [] });
    eventIds.push(past.id);
    await community.rsvpEvent(actors.confirmed.id, past.id, "RSVP");
    const pastChat = (await community.getEvent(actors.confirmed.id, past.id)).conversation!.id;
    await prisma.event.update({ where: { id: past.id }, data: { startsAt: new Date(Date.now() - 86_400_000) } });
    if (operation === "leave") await community.leaveCircle(actors.confirmed.id, circle.id);
    else {
      const member = await prisma.circleMember.findUniqueOrThrow({ where: { circleId_userId: { circleId: circle.id, userId: actors.confirmed.id } } });
      const membership = await import("@/server/services/circle-membership-service");
      await membership.reviewCircleMembership(actors.owner.id, circle.id, member.id, false);
    }
    expect(await prisma.eventAttendee.findUnique({ where: { eventId_userId: { eventId: event.id, userId: actors.confirmed.id } } })).toMatchObject({ status: "CANCELLED" });
    expect(await prisma.eventAttendee.findUnique({ where: { eventId_userId: { eventId: event.id, userId: actors.next.id } } })).toMatchObject({ status: "RSVP" });
    expect(await prisma.eventAttendee.findUnique({ where: { eventId_userId: { eventId: past.id, userId: actors.confirmed.id } } })).toMatchObject({ status: "RSVP" });
    const messaging = await import("@/server/services/messaging-service");
    for (const conversationId of [futureChat, pastChat]) {
      expect(await prisma.conversationParticipant.findUnique({ where: { conversationId_userId: { conversationId, userId: actors.confirmed.id } } })).toMatchObject({ status: "LEFT" });
      await expect(messaging.getConversation(actors.confirmed.id, conversationId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    await expect(community.getEvent(actors.confirmed.id, event.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const before = await prisma.notification.count({ where: { userId: actors.confirmed.id, actionUrl: `/events/${event.id}` } });
    const updatedTitle = `${marker} confidential-updated-${operation}`;
    await community.updateEvent(actors.owner.id, event.id, { title: updatedTitle });
    await community.cancelEvent(actors.owner.id, event.id);
    expect(await prisma.notification.count({ where: { userId: actors.confirmed.id, actionUrl: `/events/${event.id}` } })).toBe(before);
    const remainingNotices = await prisma.notification.findMany({ where: { actionUrl: `/events/${event.id}` } });
    expect(remainingNotices.every(({ body }) => !body.includes(updatedTitle))).toBe(true);
  });

  it.each(["leave", "remove"] as const)("preserves public Circle event attendance on member %s", async (operation) => {
    const circle = await community.createCircle(actors.owner.id, { name: `Public event ${randomUUID().slice(0, 8)}`, description: "A public community whose public events remain accessible after membership changes.", rules: "Be thoughtful and respect everyone participating.", category: "Engineering", visibility: "PUBLIC", tags: [] });
    circleIds.push(circle.id);
    const member = await community.joinCircle(actors.confirmed.id, circle.id);
    const event = await community.createEvent(actors.owner.id, { circleId: circle.id, title: `${marker} public-${operation}`, description: "A public workshop that does not require Circle membership to attend.", startsAt: future().toISOString(), timezone: "UTC", mode: "ONLINE", tags: [] });
    eventIds.push(event.id);
    await community.rsvpEvent(actors.confirmed.id, event.id, "RSVP");
    if (operation === "leave") await community.leaveCircle(actors.confirmed.id, circle.id);
    else {
      const membership = await import("@/server/services/circle-membership-service");
      await membership.reviewCircleMembership(actors.owner.id, circle.id, member.id, false);
    }
    const detail = await community.getEvent(actors.confirmed.id, event.id);
    expect(detail.viewerStatus).toBe("RSVP");
    expect(await prisma.conversationParticipant.findUnique({ where: { conversationId_userId: { conversationId: detail.conversation!.id, userId: actors.confirmed.id } } })).toMatchObject({ status: "ACTIVE" });
  });
});
