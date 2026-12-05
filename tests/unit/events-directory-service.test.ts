import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eventDirectoryQuerySchema } from "@/lib/validation/community";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  notify: vi.fn(),
  notifyMany: vi.fn(),
  append: vi.fn(),
  db: {
    $queryRaw: vi.fn(),
    event: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    eventAttendee: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn(), upsert: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    circle: { findFirst: vi.fn() },
    contentRestriction: { findFirst: vi.fn(), findMany: vi.fn() },
    conversation: { update: vi.fn() },
    conversationParticipant: { upsert: vi.fn(), updateMany: vi.fn() },
    analyticsEvent: { create: vi.fn() },
  },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.db, $transaction: mocks.transaction } }));
vi.mock("@/server/services/engagement-outbox", () => ({ appendEngagementEvent: mocks.append, createNotificationWithEvent: mocks.notify, createNotificationsWithEvents: mocks.notifyMany }));

import { getEvent, listEventPage, listEvents, revokePrivateCircleEventAccess, rsvpEvent, updateEvent } from "@/server/services/community-service";
import type { Prisma } from "@prisma/client";

const now = new Date("2026-10-01T10:00:00.000Z");
const startsAt = new Date("2026-10-10T10:00:00.000Z");
const identity = (id = "host") => ({ id, profile: { firstName: "Private", lastName: "Member", headline: "Private expertise", avatarUrl: "/private-photo" }, preference: { defaultProfileVisibility: "PRIVATE" }, profilePrivacy: [] });
const fixture = (id = "event-a") => ({
  id, organizerId: "host", circleId: null, title: "Product workshop", description: "A workshop to build helpful collaborative products.",
  startsAt, endsAt: null, timezone: "UTC", location: "Bengaluru", mode: "ONLINE", tags: ["Design"], cancelledAt: null,
  capacity: 1, meetingUrl: "https://example.com/private-meeting", organizer: identity(), circle: null,
  attendees: [], _count: { attendees: 1 }, conversation: { id: "chat" },
});

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now); vi.resetAllMocks();
  mocks.transaction.mockImplementation((work: (db: typeof mocks.db) => Promise<unknown>) => work(mocks.db));
  mocks.db.contentRestriction.findMany.mockResolvedValue([]);
  mocks.db.contentRestriction.findFirst.mockResolvedValue(null);
  mocks.db.event.findMany.mockResolvedValue([]);
  mocks.db.event.findFirst.mockResolvedValue(fixture());
  mocks.db.event.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...fixture(), ...data }));
  mocks.db.eventAttendee.findUnique.mockResolvedValue(null);
  mocks.db.eventAttendee.findMany.mockResolvedValue([]);
  mocks.db.eventAttendee.count.mockResolvedValue(1);
  mocks.db.eventAttendee.groupBy.mockResolvedValue([]);
  mocks.db.eventAttendee.update.mockImplementation(({ where, data }: { where: { id: string }; data: object }) => Promise.resolve({ id: where.id, updatedAt: now, ...data }));
  mocks.db.eventAttendee.upsert.mockImplementation(({ create }: { create: object }) => Promise.resolve({ id: "attendance", ...create }));
});
afterEach(() => vi.useRealTimers());

describe("strict event directory filters", () => {
  it("defaults to a bounded 12-event page and normalizes dates without losing exclusive ISO boundaries", () => {
    expect(eventDirectoryQuerySchema.parse({})).toEqual({ view: "recommended", limit: 12 });
    expect(eventDirectoryQuerySchema.parse({ from: "2026-10-01", to: "2026-10-01" })).toMatchObject({ from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z" });
    expect(eventDirectoryQuerySchema.parse({ to: "2026-11-01T00:00:00Z" }).to).toBe("2026-11-01T00:00:00.000Z");
    for (const value of [{ view: "all" }, { mode: "remote" }, { limit: "51" }, { q: "x".repeat(201) }, { from: "2026-02-31" }, { from: "2026-11-01", to: "2026-10-01" }, { unknown: "ignored" }]) {
      expect(eventDirectoryQuerySchema.safeParse(value).success).toBe(false);
    }
  });

  it("applies attendance, format, search and time-range filters before pagination", async () => {
    await listEventPage("viewer", { view: "attending", mode: "ONLINE", q: "Design", from: "2026-10-01", to: "2026-11-01T00:00:00.000Z" });
    const query = mocks.db.event.findMany.mock.calls[0]![0];
    expect(query.take).toBe(13);
    expect(query.orderBy).toEqual([{ startsAt: "asc" }, { id: "asc" }]);
    expect(query.where).toMatchObject({ mode: "ONLINE", cancelledAt: null, attendees: { some: { userId: "viewer", status: { in: ["RSVP", "ATTENDING", "WAITLISTED"] } } } });
    expect(query.where.AND).toEqual(expect.arrayContaining([
      { startsAt: { gte: new Date("2026-10-01"), lt: new Date("2026-11-01") } },
      { OR: expect.arrayContaining([{ location: { contains: "Design", mode: "insensitive" } }, { tags: { has: "Design" } }]) },
    ]));
  });
});

describe("stable scoped event cursors", () => {
  it("uses startsAt plus ID keysets, retains the original cutoff, and preserves the array helper", async () => {
    mocks.db.event.findMany.mockResolvedValueOnce([fixture("a"), fixture("b"), fixture("c")]);
    const first = await listEventPage("viewer", { limit: 2 });
    expect(first.events.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    vi.setSystemTime(new Date(now.getTime() + 60_000));
    mocks.db.event.findMany.mockResolvedValueOnce([fixture("c")]);
    const next = await listEventPage("viewer", { limit: 2, cursor: first.nextCursor! });
    expect(next.events.map(({ id }) => id)).toEqual(["c"]);
    expect(next.nextCursor).toBeNull();
    const query = mocks.db.event.findMany.mock.calls[1]![0];
    expect(query.where.startsAt).toEqual({ gte: now });
    expect(query.where.AND).toContainEqual({ OR: [{ startsAt: { gt: startsAt } }, { startsAt, id: { gt: "b" } }] });
    mocks.db.event.findMany.mockResolvedValueOnce([fixture()]);
    expect(await listEvents("viewer", 3)).toHaveLength(1);
  });

  it("rejects altered, cross-viewer, cross-filter and expired cursors before querying events", async () => {
    mocks.db.event.findMany.mockResolvedValue([fixture("a"), fixture("b")]);
    const { nextCursor } = await listEventPage("viewer", { limit: 1 });
    const count = mocks.db.event.findMany.mock.calls.length;
    for (const options of [{ cursor: "invalid" }, { cursor: `${nextCursor}x` }, { cursor: nextCursor!, view: "hosting" as const }, { cursor: nextCursor!, q: "new" }, { cursor: nextCursor!, mode: "OFFLINE" as const }, { cursor: nextCursor!, from: "2026-10-02" }]) {
      await expect(listEventPage("viewer", options)).rejects.toMatchObject({ status: 400 });
    }
    await expect(listEventPage("other", { cursor: nextCursor! })).rejects.toMatchObject({ status: 400 });
    vi.setSystemTime(new Date(now.getTime() + 24 * 60 * 60_000 + 1));
    await expect(listEventPage("viewer", { cursor: nextCursor! })).rejects.toMatchObject({ status: 400 });
    expect(mocks.db.event.findMany).toHaveBeenCalledTimes(count);
  });

  it("orders past attendance newest first and keeps hosting independent of a future-only cutoff", async () => {
    await listEventPage("viewer", { view: "past" });
    const past = mocks.db.event.findMany.mock.calls[0]![0];
    expect(past.orderBy).toEqual([{ startsAt: "desc" }, { id: "desc" }]);
    expect(past.where.startsAt).toEqual({ lt: now });
    expect(JSON.stringify(past.where.AND)).toContain('"CANCELLED"');
    await listEventPage("host", { view: "hosting" });
    const hosting = mocks.db.event.findMany.mock.calls[1]![0].where;
    expect(hosting.organizerId).toBe("host");
    expect(hosting).not.toHaveProperty("startsAt");
    expect(hosting).not.toHaveProperty("cancelledAt");
  });
});

describe("event audience privacy", () => {
  it("reports actual capacity independently of the privacy-filtered attendee count", async () => {
    mocks.db.event.findMany.mockResolvedValue([{ ...fixture(), capacity: 3 }]);
    mocks.db.eventAttendee.groupBy.mockResolvedValue([{ eventId: "event-a", _count: { _all: 3 } }]);
    expect((await listEventPage("viewer")).events[0]).toMatchObject({ _count: { attendees: 1 }, availableSpots: 0, isFull: true });
    expect(mocks.db.eventAttendee.groupBy.mock.calls[0]![0].where).toEqual({ eventId: { in: ["event-a"] }, status: { in: ["RSVP", "ATTENDING"] } });
    mocks.db.eventAttendee.count.mockResolvedValue(3);
    expect(await getEvent("viewer", "event-a")).toMatchObject({ _count: { attendees: 1 }, availableSpots: 0, isFull: true });
  });
  it("filters restricted events, Circles, organizers and Circle creators before limiting rows", async () => {
    mocks.db.contentRestriction.findMany.mockResolvedValue([{ subjectType: "EVENT", subjectId: "hidden-event" }, { subjectType: "CIRCLE", subjectId: "hidden-circle" }, { subjectType: "USER", subjectId: "hidden-person" }]);
    await listEventPage("viewer");
    const { where, include } = mocks.db.event.findMany.mock.calls[0]![0];
    expect(where.id).toEqual({ notIn: ["hidden-event"] });
    expect(where.organizer).toMatchObject({ id: { notIn: ["hidden-person"] }, status: "ACTIVE", initiatedBlocks: { none: { blockedId: "viewer" } } });
    expect(where.AND).toContainEqual({ OR: [{ circleId: null }, { circle: { id: { notIn: ["hidden-circle"] }, creator: expect.objectContaining({ id: { notIn: ["hidden-person"] } }) } }] });
    expect(JSON.stringify(where.AND)).toContain('"status":"ACTIVE"');
    expect(include._count.select.attendees.where.user).toMatchObject({ id: { notIn: ["hidden-person"] } });
  });

  it("projects private identities and never gives waiting members a meeting URL or chat", async () => {
    mocks.db.event.findMany.mockResolvedValue([{ ...fixture(), attendees: [{ status: "WAITLISTED" }] }]);
    const [event] = (await listEventPage("viewer")).events;
    expect(event).toMatchObject({ owner: false, meetingUrl: null, organizer: { profile: { firstName: null, lastName: null, avatarUrl: null, headline: null } } });
    mocks.db.eventAttendee.findUnique.mockResolvedValue({ status: "WAITLISTED" });
    const detail = await getEvent("viewer", "event-a");
    expect(detail).toMatchObject({ viewerStatus: "WAITLISTED", conversation: null, meetingUrl: null });
  });

  it("limits the displayed attendee directory truthfully and preserves safe profile projections", async () => {
    mocks.db.event.findFirst.mockResolvedValue({ ...fixture(), attendees: Array.from({ length: 201 }, (_, index) => ({ id: `attendance-${index}`, user: identity(`member-${index}`) })) });
    const detail = await getEvent("viewer", "event-a");
    expect(detail.attendees).toHaveLength(200);
    expect(detail.attendeesTruncated).toBe(true);
    expect(detail.attendees[0]?.user.profile.avatarUrl).toBeNull();
    expect(mocks.db.event.findFirst.mock.calls[0]![0].include.attendees.take).toBe(201);
  });

  it("requires active private-Circle membership before joining an event", async () => {
    mocks.db.event.findFirst.mockResolvedValue({ ...fixture(), circleId: "private", circle: { visibility: "PRIVATE", members: [] } });
    await expect(rsvpEvent("viewer", "event-a", "RSVP")).rejects.toMatchObject({ status: 404 });
    expect(mocks.db.eventAttendee.upsert).not.toHaveBeenCalled();
  });

  it("filters removed private-Circle members before selecting waitlist promotions", async () => {
    const event = { ...fixture(), circleId: "private" };
    mocks.db.event.findFirst.mockResolvedValue(event);
    mocks.db.event.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...event, ...data }));
    mocks.db.circle.findFirst.mockResolvedValue({ id: "private", visibility: "INVITE_ONLY", creatorId: "circle-owner" });
    mocks.db.eventAttendee.findMany.mockImplementation(({ where }: { where: { status: unknown; user?: { circleMemberships?: unknown } } }) => {
      if (where.status !== "WAITLISTED") return Promise.resolve([]);
      expect(where.user?.circleMemberships).toEqual({ some: { circleId: "private", status: "ACTIVE" } });
      return Promise.resolve([{ id: "eligible", userId: "active-member" }]);
    });
    await updateEvent("host", "event-a", { capacity: 2 });
    expect(mocks.db.eventAttendee.update).toHaveBeenCalledTimes(1);
    expect(mocks.db.eventAttendee.update).toHaveBeenCalledWith({ where: { id: "eligible" }, data: { status: "RSVP" } });
    expect(mocks.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ recipientId: "active-member" }));
  });

  it("does not promote anyone when the parent Circle becomes unavailable", async () => {
    const event = { ...fixture(), circleId: "private" };
    mocks.db.event.findFirst.mockResolvedValue(event);
    mocks.db.event.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...event, ...data }));
    mocks.db.circle.findFirst.mockResolvedValue(null);
    await updateEvent("host", "event-a", { capacity: 2 });
    expect(mocks.db.eventAttendee.update).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("locks affected private events in order, revokes old chats, and cancels only future attendance", async () => {
    const future = { ...fixture("future"), circleId: "private" };
    const past = { ...fixture("past"), circleId: "private", startsAt: new Date("2026-09-01"), conversation: { id: "past-chat" } };
    mocks.db.event.findMany.mockResolvedValueOnce([{ id: "past" }, { id: "future" }]).mockResolvedValueOnce([future, past]);
    mocks.db.eventAttendee.findUnique.mockResolvedValue({ id: "membership", status: "RSVP", updatedAt: now });
    mocks.db.circle.findFirst.mockResolvedValue({ id: "private", visibility: "PRIVATE", creatorId: "host" });
    await revokePrivateCircleEventAccess(mocks.db as unknown as Prisma.TransactionClient, { id: "private", visibility: "PRIVATE" }, "viewer");
    const lock = mocks.db.$queryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(lock.values).toEqual(["future", "past"]);
    expect(lock.sql).toContain('ORDER BY "id" FOR UPDATE');
    expect(mocks.db.conversationParticipant.updateMany).toHaveBeenCalledTimes(2);
    expect(mocks.db.eventAttendee.update).toHaveBeenCalledOnce();
    expect(mocks.db.eventAttendee.update).toHaveBeenCalledWith({ where: { id: "membership" }, data: { status: "CANCELLED" } });
    expect(mocks.append).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ recipientId: "viewer", payload: { eventId: "future", status: "CANCELLED" } }));
  });

  it("leaves public Circle attendance and event chats untouched", async () => {
    await revokePrivateCircleEventAccess(mocks.db as unknown as Prisma.TransactionClient, { id: "public", visibility: "PUBLIC" }, "viewer");
    expect(mocks.db.event.findMany).not.toHaveBeenCalled();
    expect(mocks.db.$queryRaw).not.toHaveBeenCalled();
    expect(mocks.db.eventAttendee.update).not.toHaveBeenCalled();
    expect(mocks.db.conversationParticipant.updateMany).not.toHaveBeenCalled();
  });
});
