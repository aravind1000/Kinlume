import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventCreateSchema, eventUpdateSchema } from "@/lib/validation/community";
import { opportunityCreateSchema, opportunityUpdateSchema } from "@/lib/validation/opportunities";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  moderate: vi.fn(),
  db: {
    opportunity: { findFirst: vi.fn(), update: vi.fn() },
    skill: { upsert: vi.fn() },
    event: { findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    eventAttendee: { count: vi.fn(), groupBy: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    conversation: { update: vi.fn() },
    conversationParticipant: { upsert: vi.fn(), updateMany: vi.fn() },
    engagementEvent: { upsert: vi.fn() },
    notification: { upsert: vi.fn() },
    circleMember: { findUnique: vi.fn(), update: vi.fn() },
    contentRestriction: { findFirst: vi.fn(), findMany: vi.fn() },
    moderationCheck: { create: vi.fn() },
    moderationReview: { findFirst: vi.fn(), create: vi.fn() },
    moderationEvidence: { create: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.db, $transaction: mocks.transaction } }));
vi.mock("@/server/providers/moderation", () => ({ getModerationProvider: () => ({ checkText: mocks.moderate }) }));

import { updateOpportunity } from "@/server/services/opportunity-service";
import { leaveCircle, listEvents, updateEvent } from "@/server/services/community-service";

const future = (days: number) => new Date(Date.now() + days * 86_400_000);
const eventFixture = () => ({
  id: "event", organizerId: "owner", title: "Original event", description: "An event with a practical and informative workshop.",
  startsAt: future(2), endsAt: future(3), timezone: "Asia/Kolkata", capacity: 1,
  cancelledAt: null, location: null, meetingUrl: "https://example.com/meeting", mode: "ONLINE", tags: [],
  conversation: { id: "event-chat" }, organizer: { id: "owner", profile: null, preference: null, profilePrivacy: [] }, attendees: [],
});

describe("resource update validation", () => {
  it("preserves omitted fields without resetting creation defaults", () => {
    expect(opportunityUpdateSchema.parse({ title: "Revised opportunity" })).toEqual({ title: "Revised opportunity" });
    expect(opportunityUpdateSchema.parse({ status: "CLOSED" })).toEqual({ status: "CLOSED" });
    expect(eventUpdateSchema.parse({ title: "Revised event" })).toEqual({ title: "Revised event" });
  });

  it("clears nullable values and rejects empty or unauthorized field updates", () => {
    expect(opportunityUpdateSchema.parse({ budgetMin: null, deadline: null, skills: [] })).toEqual({ budgetMin: null, deadline: null, skills: [] });
    expect(eventUpdateSchema.parse({ capacity: null, meetingUrl: null, endsAt: null })).toEqual({ capacity: null, meetingUrl: null, endsAt: null });
    expect(opportunityUpdateSchema.safeParse({}).success).toBe(false);
    expect(eventUpdateSchema.safeParse({}).success).toBe(false);
    expect(opportunityUpdateSchema.safeParse({ creatorId: "other" }).success).toBe(false);
    expect(eventUpdateSchema.safeParse({ organizerId: "other", circleId: "other" }).success).toBe(false);
    expect(eventUpdateSchema.safeParse({ meetingUrl: "javascript:alert(1)" }).success).toBe(false);
  });

  it("validates schedules, timezone, and budgets while allowing one side of a partial update", () => {
    expect(opportunityUpdateSchema.safeParse({ budgetMin: 500, budgetMax: 100 }).success).toBe(false);
    expect(opportunityUpdateSchema.safeParse({ budgetMin: 500 }).success).toBe(true);
    expect(eventUpdateSchema.safeParse({ startsAt: future(3).toISOString(), endsAt: future(2).toISOString() }).success).toBe(false);
    expect(eventUpdateSchema.safeParse({ startsAt: "2000-01-01T00:00:00.000Z" }).success).toBe(false);
    expect(eventUpdateSchema.safeParse({ timezone: "MadeUp/Timezone" }).success).toBe(false);
    expect(eventUpdateSchema.safeParse({ timezone: "Asia/Kolkata" }).success).toBe(true);
  });

  it("prevents formatting-only resource titles or descriptions becoming empty rows", () => {
    expect(opportunityCreateSchema.safeParse({ type: "PROJECT", title: "<br>", description: "<strong> </strong><strong> </strong>" }).success).toBe(false);
    expect(eventCreateSchema.safeParse({ title: "<br>", description: "A meaningful event description for attendees.", startsAt: future(1).toISOString(), timezone: "UTC", mode: "ONLINE" }).success).toBe(false);
    expect(eventCreateSchema.safeParse({ title: "Past event", description: "A meaningful event description for attendees.", startsAt: "2000-01-01T00:00:00.000Z", timezone: "UTC", mode: "ONLINE" }).success).toBe(false);
  });
});

describe("resource owner edits", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.transaction.mockImplementation((callback: (tx: typeof mocks.db) => Promise<unknown>) => callback(mocks.db));
    mocks.moderate.mockResolvedValue({ decision: "ALLOW", labels: [], confidence: 0.99, provider: "test", durationMs: 1, attempts: 1 });
    mocks.db.contentRestriction.findFirst.mockResolvedValue(null);
    mocks.db.contentRestriction.findMany.mockResolvedValue([]);
    mocks.db.moderationCheck.create.mockResolvedValue({ id: "moderation-check" });
    mocks.db.moderationReview.findFirst.mockResolvedValue(null);
    mocks.db.moderationReview.create.mockResolvedValue({ id: "moderation-review" });
    mocks.db.opportunity.findFirst.mockResolvedValue({ id: "opportunity", creatorId: "owner", title: "Original opportunity", description: "A useful opportunity with meaningful responsibilities.", budgetMin: 100, budgetMax: 500, status: "OPEN" });
    mocks.db.skill.upsert.mockImplementation(({ create }: { create: { slug: string; name: string } }) => Promise.resolve({ id: create.slug, name: create.name }));
    mocks.db.event.findFirst.mockResolvedValue(eventFixture());
    mocks.db.event.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...eventFixture(), ...data }));
    mocks.db.eventAttendee.findUnique.mockResolvedValue(null);
    mocks.db.eventAttendee.count.mockResolvedValue(1);
    mocks.db.eventAttendee.groupBy.mockResolvedValue([]);
    mocks.db.eventAttendee.findMany.mockResolvedValue([]);
    mocks.db.eventAttendee.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: { status: string } }) => ({ id: where.id, userId: "waiting-member", updatedAt: new Date("2026-09-30T12:00:00.000Z"), ...data }));
    mocks.db.engagementEvent.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, id: `event-${String(create.idempotencyKey)}`, sequence: 1n }));
    mocks.db.notification.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, id: `notification-${String(create.idempotencyKey)}`, readAt: null, createdAt: new Date() }));
  });

  it("checks ownership before applying either resource update", async () => {
    mocks.db.opportunity.findFirst.mockResolvedValue(null);
    mocks.db.event.findFirst.mockResolvedValue(null);
    await expect(updateOpportunity("outsider", "opportunity", { title: "Hijacked opportunity" })).rejects.toMatchObject({ status: 404 });
    await expect(updateEvent("outsider", "event", { title: "Hijacked event" })).rejects.toMatchObject({ status: 404 });
    expect(mocks.db.opportunity.update).not.toHaveBeenCalled();
    expect(mocks.db.event.update).not.toHaveBeenCalled();
    expect(mocks.moderate).not.toHaveBeenCalled();
  });

  it("checks partial budgets against the persisted other boundary", async () => {
    await expect(updateOpportunity("owner", "opportunity", { budgetMin: 600 })).rejects.toMatchObject({ status: 400 });
    await expect(updateOpportunity("owner", "opportunity", { budgetMax: 50 })).rejects.toMatchObject({ status: 400 });
    expect(mocks.db.opportunity.update).not.toHaveBeenCalled();
    await updateOpportunity("owner", "opportunity", { budgetMin: null, budgetMax: 50 });
    expect(mocks.db.opportunity.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ budgetMin: null, budgetMax: 50 }) }));
  });

  it("replaces skills once per normalized name and leaves omitted fields and the slug intact", async () => {
    await updateOpportunity("owner", "opportunity", { title: "Revised opportunity", skills: ["TypeScript", "typescript", "ＴｙｐｅＳｃｒｉｐｔ"], deadline: null });
    expect(mocks.db.skill.upsert).toHaveBeenCalledTimes(1);
    const data = mocks.db.opportunity.update.mock.calls[0]![0].data;
    expect(data).toMatchObject({ title: "Revised opportunity", deadline: null, skills: { deleteMany: {}, create: [{ skillId: expect.any(String) }] } });
    expect(data).not.toHaveProperty("slug");
    expect(data).not.toHaveProperty("status");
    expect(data).not.toHaveProperty("remote");
  });

  it("refuses unsafe edits without writing resource content", async () => {
    mocks.moderate.mockResolvedValue({ decision: "HOLD", labels: ["unsafe"], confidence: 0.99, provider: "test", durationMs: 1, attempts: 1 });
    await expect(updateOpportunity("owner", "opportunity", { title: "Unsafe opportunity" })).rejects.toMatchObject({ status: 422, code: "CONTENT_HELD" });
    await expect(updateEvent("owner", "event", { description: "Unsafe event description that is rejected by moderation." })).rejects.toMatchObject({ status: 422, code: "CONTENT_HELD" });
    expect(mocks.db.opportunity.update).not.toHaveBeenCalled();
    expect(mocks.db.event.update).not.toHaveBeenCalled();
  });

  it("checks partial event times against persisted dates and protects confirmed places", async () => {
    await expect(updateEvent("owner", "event", { startsAt: future(4).toISOString() })).rejects.toMatchObject({ status: 400 });
    await expect(updateEvent("owner", "event", { endsAt: future(1).toISOString() })).rejects.toMatchObject({ status: 400 });
    mocks.db.eventAttendee.count.mockResolvedValue(3);
    await expect(updateEvent("owner", "event", { capacity: 2 })).rejects.toMatchObject({ status: 400 });
    expect(mocks.db.event.update).not.toHaveBeenCalled();
  });

  it("prevents edits of cancelled or started events", async () => {
    mocks.db.event.findFirst.mockResolvedValue({ ...eventFixture(), cancelledAt: new Date() });
    await expect(updateEvent("owner", "event", { title: "Revised event" })).rejects.toMatchObject({ status: 409 });
    mocks.db.event.findFirst.mockResolvedValue({ ...eventFixture(), startsAt: new Date("2000-01-01") });
    await expect(updateEvent("owner", "event", { startsAt: future(1).toISOString() })).rejects.toMatchObject({ status: 409 });
    expect(mocks.db.event.update).not.toHaveBeenCalled();
  });

  it("notifies attendees, synchronizes chat titles, and confirms waiting members when capacity increases", async () => {
    mocks.db.eventAttendee.findMany.mockImplementation(({ where }: { where: { status: unknown } }) => Promise.resolve(where.status === "WAITLISTED" ? [{ id: "waiting-row", userId: "waiting-member" }] : [{ userId: "attendee" }, { userId: "waiting-member" }]));
    await updateEvent("owner", "event", { title: "Expanded workshop", capacity: 2 });
    expect(mocks.db.conversation.update).toHaveBeenCalledWith({ where: { id: "event-chat" }, data: { title: "Expanded workshop" } });
    expect(mocks.db.notification.upsert.mock.calls.map(([args]) => args.create)).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: "attendee", title: "Event details updated" }),
      expect.objectContaining({ userId: "waiting-member", title: "Event details updated" }),
      expect.objectContaining({ userId: "waiting-member", title: "Your event place is confirmed" }),
    ]));
    expect(mocks.db.eventAttendee.update).toHaveBeenCalledWith({ where: { id: "waiting-row" }, data: { status: "RSVP" } });
    expect(mocks.db.conversationParticipant.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { conversationId_userId: { conversationId: "event-chat", userId: "waiting-member" } } }));
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalled();
  });

  it("does not notify attendees when an edit leaves the event unchanged", async () => {
    await updateEvent("owner", "event", { title: "Original event" });
    expect(mocks.db.event.update).not.toHaveBeenCalled();
    expect(mocks.db.notification.upsert).not.toHaveBeenCalled();
  });

  it("retains organizer controls for cancelled listings without leaking their meeting link", async () => {
    mocks.db.event.findMany.mockResolvedValue([{ ...eventFixture(), cancelledAt: new Date() }]);
    const events = await listEvents("owner", 20, { view: "hosting" });
    expect(events[0]).toMatchObject({ owner: true, meetingUrl: null });
    const where = mocks.db.event.findMany.mock.calls[0]![0].where;
    expect(where.organizerId).toBe("owner");
    expect(where).not.toHaveProperty("cancelledAt");
    expect(where).not.toHaveProperty("startsAt");
  });

  it("does not let a removed Circle member clear the restriction by leaving and rejoining", async () => {
    mocks.db.circleMember.findUnique.mockResolvedValue({ id: "member", role: "MEMBER", status: "REMOVED", circle: { conversation: null } });
    await expect(leaveCircle("removed-user", "circle")).rejects.toMatchObject({ status: 403 });
    expect(mocks.db.circleMember.update).not.toHaveBeenCalled();
  });
});
