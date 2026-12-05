import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma, type CircleVisibility, type EventMode, type PostType } from "@prisma/client";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { uniqueSlug } from "@/lib/text/slug";
import { publicActorWhere } from "./user-eligibility";
import { createDiscussionPost, createDiscussionComment, listDiscussionPosts, listDiscussionComments } from "./circle-discussion-service";
import { eventDirectoryQuerySchema, type EventDirectoryQuery, type UpdateEventInput } from "@/lib/validation/community";
import {
  appendEngagementEvent,
  createNotificationWithEvent,
  createNotificationsWithEvents,
} from "./engagement-outbox";
import { evaluateContent } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { activeRestrictionSet, assertModeratedSubjectVisible, identityModerationSubjects, projectModeratedIdentity, type ActiveRestrictionSet } from "./moderation-projection-service";

const publicIdentitySelect = Prisma.validator<Prisma.UserSelect>()({ id: true, profile: true, preference: true, profilePrivacy: true });
type PublicIdentity = Prisma.UserGetPayload<{ select: typeof publicIdentitySelect }>;

async function serializableTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === 2) throw error;
    }
  }
  throw new Error("Serializable transaction retry exhausted");
}

function publicIdentity(rawUser: PublicIdentity, restrictions: ActiveRestrictionSet) {
  const user = projectModeratedIdentity(rawUser, restrictions);
  const privacy = new Map(user.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const visible = (field: string) => (privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "PUBLIC") === "PUBLIC";
  return { id: user.id, profile: { firstName: visible("name") ? user.profile?.firstName : null, lastName: visible("name") ? user.profile?.lastName : null, headline: visible("headline") ? user.profile?.headline : null, avatarUrl: visible("avatarUrl") ? user.profile?.avatarUrl : null } };
}

export async function listCircles(userId: string, q: string | undefined, limit: number, options: { view?: "recommended" | "joined" | "growing"; category?: string } = {}) {
  const restrictions = await activeRestrictionSet(["CIRCLE", ...identityModerationSubjects]);
  const circles = await prisma.circle.findMany({
    where: {
      id: { notIn: [...restrictions.ids("CIRCLE")] },
      OR: [{ visibility: "PUBLIC" }, { members: { some: { userId, status: { in: ["ACTIVE", "PENDING"] } } } }],
      creator: publicActorWhere(userId),
      ...(options.view === "joined" ? { members: { some: { userId, status: "ACTIVE" as const } } } : {}),
      ...(options.category ? { category: { equals: options.category, mode: "insensitive" as const } } : {}),
      ...(q ? { AND: { OR: [{ name: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }, { tags: { has: q } }] } } : {}),
    },
    include: {
      creator: { select: publicIdentitySelect },
      members: { where: { userId }, select: { role: true, status: true, invitedAt: true } },
      _count: { select: { members: true, posts: true, events: true } },
    },
    orderBy: [{ memberCount: "desc" }, { createdAt: "desc" }],
    take: limit,
  });
  return circles.map(({ creator, ...circle }) => circle.visibility !== "PUBLIC" && circle.members[0]?.status !== "ACTIVE" ? { id: circle.id, name: circle.name, rules: circle.rules, visibility: circle.visibility, members: circle.members, description: "Review this Circle invitation or pending access request.", memberCount: 0, tags: [], _count: { members: 0, posts: 0, events: 0 }, creator: publicIdentity(creator, restrictions) } : { ...circle, creator: publicIdentity(creator, restrictions) });
}

export async function createCircle(userId: string, input: { name: string; description: string; category: string; rules: string; visibility: CircleVisibility; tags: string[] }) {
  const id = randomUUID();
  const name = sanitizePlainText(input.name, 100);
  const description = sanitizePlainText(input.description, 3_000);
  const rules = sanitizePlainText(input.rules, 3_000);
  const content = `${name}\n${description}\n${rules}`;
  return executeModeratedMutation({
    evaluate: () => evaluateContent({ actorId: userId, surface: "CIRCLE", content, sourceId: id }),
    subject: { type: "CIRCLE", id },
    evidence: { content },
    authorize: async (tx) => {
      if (!await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } })) throw notFound("Member");
    },
    publish: (tx) => tx.circle.create({
      data: {
        id,
        creatorId: userId,
        name,
        slug: uniqueSlug(input.name, "circle"),
        description,
        category: sanitizePlainText(input.category, 80),
        rules,
        visibility: input.visibility,
        tags: input.tags.map((tag) => sanitizePlainText(tag, 40)),
        memberCount: 1,
        members: { create: { userId, role: "OWNER", status: "ACTIVE" } },
        conversation: { create: { kind: "CIRCLE", title: name, participants: { create: { userId } } } },
      },
      include: { members: true },
    }),
  });
}

export async function joinCircle(userId: string, circleId: string) {
  await assertModeratedSubjectVisible("CIRCLE", circleId);
  const operationId = crypto.randomUUID();
  const circle = await prisma.circle.findFirst({ where: { id: circleId, creator: publicActorWhere(userId) }, select: { id: true, visibility: true, conversation: { select: { id: true } } } });
  if (!circle) throw notFound("Circle");
  const status = circle.visibility === "PUBLIC" ? "ACTIVE" as const : "PENDING" as const;
  return serializableTransaction(async (tx) => {
    const existing = await tx.circleMember.findUnique({ where: { circleId_userId: { circleId, userId } } });
    if (existing?.status === "REMOVED") throw forbidden("Your membership was removed by a Circle moderator");
    if (existing?.status === "ACTIVE" || (existing?.status === "PENDING" && existing.invitedAt)) return existing;
    if (circle.visibility === "INVITE_ONLY") throw forbidden("This Circle requires an invitation from its owner");
    const member = await tx.circleMember.upsert({ where: { circleId_userId: { circleId, userId } }, create: { circleId, userId, status }, update: { status, invitedAt: null } });
    if (member.status === "ACTIVE") {
      await tx.circle.update({ where: { id: circleId }, data: { memberCount: { increment: 1 } } });
      if (circle.conversation) await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId: circle.conversation.id, userId } }, create: { conversationId: circle.conversation.id, userId }, update: { status: "ACTIVE", leftAt: null } });
      await tx.analyticsEvent.create({ data: { userId, type: "CIRCLE_JOINED", metadata: { circleId } } });
    }
    await appendEngagementEvent(tx, {
      idempotencyKey: `circle.membership.${member.status.toLowerCase()}:${member.id}:${operationId}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "CIRCLE_MEMBERSHIP_CHANGED",
      sourceType: "CIRCLE_MEMBERSHIP",
      sourceId: member.id,
      payload: { circleId, membershipId: member.id, status: member.status },
    });
    if (member.status === "PENDING" && existing?.status !== "PENDING") {
      const owner = await tx.circle.findUnique({ where: { id: circleId }, select: { creatorId: true, name: true } });
      if (owner) await createNotificationWithEvent(tx, {
        idempotencyKey: `circle.membership.requested:${member.id}:${operationId}:${owner.creatorId}`,
        recipientId: owner.creatorId,
        actorId: userId,
        type: "CIRCLE_MEMBERSHIP_CHANGED",
        sourceType: "CIRCLE_MEMBERSHIP",
        sourceId: member.id,
        payload: { circleId, membershipId: member.id, status: "REQUESTED" },
        notification: {
          type: "CIRCLE_ACTIVITY",
          title: "Circle access requested",
          body: `A member requested access to ${owner.name}.`,
          actionUrl: `/circles/${circleId}`,
          metadata: { circleId, membershipId: member.id, status: "REQUESTED" },
        },
      });
    }
    return member;
  });
}

export async function listCirclePosts(userId: string, circleId: string, limit: number) {
  const posts: Awaited<ReturnType<typeof listDiscussionPosts>>["posts"] = [];
  const maximum = Math.min(100, Math.max(1, limit));
  let cursor: string | undefined;
  do {
    const page = await listDiscussionPosts(userId, circleId, { limit: Math.min(50, maximum - posts.length), cursor });
    posts.push(...page.posts);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && posts.length < maximum);
  return posts;
}

export async function createCirclePost(userId: string, circleId: string, input: { type: PostType; title?: string; body: string }) {
  return createDiscussionPost(userId, circleId, input);
}

export async function leaveCircle(userId: string, circleId: string) {
  const operationId = crypto.randomUUID();
  return serializableTransaction(async (tx) => {
    const member = await tx.circleMember.findUnique({ where: { circleId_userId: { circleId, userId } }, include: { circle: { select: { id: true, visibility: true, conversation: { select: { id: true } } } } } });
    if (!member) throw notFound("Circle membership");
    if (member.role === "OWNER") throw forbidden("The Circle owner cannot leave their Circle");
    if (member.status === "REMOVED") throw forbidden("Your membership was removed by a Circle moderator");
    if (member.status === "LEFT") return member;
    if (member.status === "ACTIVE") await tx.circle.update({ where: { id: circleId }, data: { memberCount: { decrement: 1 } } });
    if (member.circle.conversation) await tx.conversationParticipant.updateMany({ where: { conversationId: member.circle.conversation.id, userId }, data: { status: "LEFT", leftAt: new Date() } });
    const updated = await tx.circleMember.update({ where: { id: member.id }, data: { status: "LEFT", invitedAt: null } });
    await revokePrivateCircleEventAccess(tx, member.circle, userId);
    await appendEngagementEvent(tx, {
      idempotencyKey: `circle.membership.left:${member.id}:${operationId}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "CIRCLE_MEMBERSHIP_CHANGED",
      sourceType: "CIRCLE_MEMBERSHIP",
      sourceId: member.id,
      payload: { circleId, membershipId: member.id, status: "LEFT" },
    });
    return updated;
  });
}

export async function getCircle(userId: string, circleId: string) {
  await assertModeratedSubjectVisible("CIRCLE", circleId);
  const restrictions = await activeRestrictionSet(identityModerationSubjects);
  const circle = await prisma.circle.findFirst({
    where: { id: circleId, creator: publicActorWhere(userId), OR: [{ visibility: "PUBLIC" }, { members: { some: { userId, status: { in: ["ACTIVE", "PENDING"] } } } }] },
    include: { creator: { select: publicIdentitySelect }, members: { where: { status: "ACTIVE", user: publicActorWhere(userId) }, include: { user: { select: publicIdentitySelect } }, take: 100 }, _count: { select: { posts: true, events: true, members: true } } },
  });
  if (!circle) throw notFound("Circle");
  const viewerMembership = await prisma.circleMember.findUnique({ where: { circleId_userId: { circleId, userId } }, select: { role: true, status: true, invitedAt: true } });
  const preview = circle.visibility !== "PUBLIC" && viewerMembership?.status !== "ACTIVE";
  if (preview) return { id: circle.id, name: circle.name, rules: circle.rules, visibility: circle.visibility, description: "Membership is required to see this Circle's discussions.", memberCount: 0, tags: [], _count: { posts: 0, events: 0, members: 0 }, preview: true, viewerMembership, creator: publicIdentity(circle.creator, restrictions), members: [] };
  return { ...circle, preview: false, viewerMembership, creator: publicIdentity(circle.creator, restrictions), members: circle.members.map(({ user, ...member }) => ({ ...member, user: publicIdentity(user, restrictions) })) };
}

export async function listCircleComments(userId: string, postId: string, limit: number) {
  return (await listDiscussionComments(userId, postId, { limit })).comments;
}

export async function createCircleComment(userId: string, postId: string, value: string) {
  return createDiscussionComment(userId, postId, { body: value });
}

const eventRestrictionTypes = ["EVENT", "CIRCLE", ...identityModerationSubjects] as const;
type EventDirectoryOptions = Partial<EventDirectoryQuery>;
const eventCursorSchema = z.object({ v: z.literal(1), id: z.string().min(1).max(200), startsAt: z.string().datetime(), snapshot: z.string().datetime(), scope: z.string().length(64) }).strict();
type EventCursor = z.infer<typeof eventCursorSchema>;

function eventActorWhere(userId: string, restrictions: ActiveRestrictionSet): Prisma.UserWhereInput {
  return { ...publicActorWhere(userId), id: { notIn: [...restrictions.ids("USER")] } };
}
function eventVisibilityWhere(userId: string, restrictions: ActiveRestrictionSet): Prisma.EventWhereInput {
  return {
    id: { notIn: [...restrictions.ids("EVENT")] },
    organizer: eventActorWhere(userId, restrictions),
    AND: [
      { OR: [{ circleId: null }, { circle: { id: { notIn: [...restrictions.ids("CIRCLE")] }, creator: eventActorWhere(userId, restrictions) } }] },
      { OR: [{ organizerId: userId }, { circleId: null }, { circle: { visibility: "PUBLIC" } }, { circle: { members: { some: { userId, status: "ACTIVE" } } } }] },
    ],
  };
}
function eventCursorScope(userId: string, options: EventDirectoryQuery) {
  return createHash("sha256").update(JSON.stringify([userId, options.view, options.mode ?? null, options.q || null, options.from ?? null, options.to ?? null])).digest("hex");
}
function eventCursorSignature(payload: string) {
  return createHmac("sha256", getEnv().AUTH_SECRET).update(`nexion:event-directory:v1:${payload}`).digest();
}
function encodeEventCursor(value: EventCursor) {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${payload}.${eventCursorSignature(payload).toString("base64url")}`;
}
function decodeEventCursor(value: string, scope: string, now: Date): EventCursor {
  try {
    const parts = value.split(".");
    if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) throw new Error("encoding");
    const [payload, rawSignature] = parts as [string, string];
    const signature = Buffer.from(rawSignature, "base64url");
    const expected = eventCursorSignature(payload);
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected) || signature.toString("base64url") !== rawSignature) throw new Error("signature");
    const cursor = eventCursorSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    const age = now.getTime() - new Date(cursor.snapshot).getTime();
    if (cursor.scope !== scope || age < -30_000 || age > 24 * 60 * 60_000) throw new Error("scope");
    return cursor;
  } catch { throw badRequest("This event cursor is invalid or expired. Refresh the events list."); }
}

export async function listEventPage(userId: string, input: EventDirectoryOptions = {}) {
  const parsed = eventDirectoryQuerySchema.safeParse(input);
  if (!parsed.success) throw badRequest("Event filters are invalid");
  const options = parsed.data;
  const scope = eventCursorScope(userId, options);
  const now = new Date();
  const cursor = options.cursor ? decodeEventCursor(options.cursor, scope, now) : null;
  const snapshot = cursor ? new Date(cursor.snapshot) : now;
  const restrictions = await activeRestrictionSet(eventRestrictionTypes);
  const visibility = eventVisibilityWhere(userId, restrictions);
  const past = options.view === "past";
  const where: Prisma.EventWhereInput = {
    ...visibility,
    ...(options.view === "hosting" ? { organizerId: userId } : { startsAt: past ? { lt: snapshot } : { gte: snapshot }, ...(!past ? { cancelledAt: null } : {}) }),
    ...(options.view === "attending" ? { attendees: { some: { userId, status: { in: ["RSVP", "ATTENDING", "WAITLISTED"] } } } } : {}),
    ...(options.mode ? { mode: options.mode } : {}),
    AND: [
      ...(visibility.AND as Prisma.EventWhereInput[]),
      ...(past ? [{ OR: [{ organizerId: userId }, { attendees: { some: { userId, status: { in: ["RSVP" as const, "ATTENDING" as const, "CANCELLED" as const] } } } }] }] : []),
      ...(options.from || options.to ? [{ startsAt: { ...(options.from ? { gte: new Date(options.from) } : {}), ...(options.to ? { lt: new Date(options.to) } : {}) } }] : []),
      ...(options.q ? [{ OR: [{ title: { contains: options.q, mode: "insensitive" as const } }, { description: { contains: options.q, mode: "insensitive" as const } }, { location: { contains: options.q, mode: "insensitive" as const } }, { tags: { has: options.q } }] }] : []),
      ...(cursor ? [{ OR: [{ startsAt: past ? { lt: new Date(cursor.startsAt) } : { gt: new Date(cursor.startsAt) } }, { startsAt: new Date(cursor.startsAt), id: past ? { lt: cursor.id } : { gt: cursor.id } }] }] : []),
    ],
  };
  const events = await prisma.event.findMany({
    where,
    include: { organizer: { select: publicIdentitySelect }, circle: { select: { id: true, name: true } }, attendees: { where: { userId }, select: { status: true } }, _count: { select: { attendees: { where: { status: { in: ["RSVP", "ATTENDING"] }, user: eventActorWhere(userId, restrictions) } } } } },
    orderBy: [{ startsAt: past ? "desc" : "asc" }, { id: past ? "desc" : "asc" }],
    take: options.limit + 1,
  });
  const page = events.slice(0, options.limit);
  const last = page.at(-1);
  // Occupancy includes every confirmed place; identity visibility must not make
  // a full event look available. One bounded aggregate avoids per-card queries.
  const occupancy = page.length ? await prisma.eventAttendee.groupBy({ by: ["eventId"], where: { eventId: { in: page.map(({ id }) => id) }, status: { in: ["RSVP", "ATTENDING"] } }, _count: { _all: true } }) : [];
  const confirmed = new Map(occupancy.map((row) => [row.eventId, row._count._all]));
  return { events: page.map(({ organizer, ...event }) => ({
    ...event,
    owner: event.organizerId === userId,
    availableSpots: event.capacity === null ? null : Math.max(0, event.capacity - (confirmed.get(event.id) ?? 0)),
    isFull: event.capacity !== null && (confirmed.get(event.id) ?? 0) >= event.capacity,
    organizer: publicIdentity(organizer, restrictions),
    meetingUrl: !event.cancelledAt && (event.organizerId === userId || event.attendees.some(({ status }) => ["RSVP", "ATTENDING"].includes(status))) ? event.meetingUrl : null,
  })), nextCursor: events.length > options.limit && last ? encodeEventCursor({ v: 1, id: last.id, startsAt: last.startsAt.toISOString(), snapshot: snapshot.toISOString(), scope }) : null };
}

export async function listEvents(userId: string, limit: number, options: Omit<EventDirectoryOptions, "cursor" | "limit"> = {}) {
  return (await listEventPage(userId, { ...options, limit })).events;
}

export async function createEvent(userId: string, input: { circleId?: string; title: string; description: string; startsAt: string; endsAt?: string; timezone: string; location?: string; meetingUrl?: string; mode: EventMode; capacity?: number; tags: string[] }) {
  await assertModeratedSubjectVisible("USER", userId);
  if (input.circleId) {
    await assertModeratedSubjectVisible("CIRCLE", input.circleId);
    const membership = await prisma.circleMember.findUnique({ where: { circleId_userId: { circleId: input.circleId, userId } } });
    if (!membership || membership.status !== "ACTIVE" || !["OWNER", "MODERATOR"].includes(membership.role)) throw forbidden("Only Circle moderators can organize Circle events");
  }
  const id = randomUUID();
  const title = sanitizePlainText(input.title, 160);
  const description = sanitizePlainText(input.description, 5_000);
  const content = `${title}\n${description}`;
  return executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: () => evaluateContent({ actorId: userId, surface: "EVENT", content, sourceId: id }),
    subject: { type: "EVENT", id },
    evidence: { content },
    authorize: async (tx) => {
      await assertModeratedSubjectVisible("USER", userId, tx);
      if (!await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } })) throw notFound("Member");
      if (input.circleId) {
        await assertModeratedSubjectVisible("CIRCLE", input.circleId, tx);
        const restrictions = await activeRestrictionSet(identityModerationSubjects, tx);
        if (!await tx.circle.findFirst({ where: { id: input.circleId, creator: eventActorWhere(userId, restrictions) }, select: { id: true } })) throw notFound("Circle");
        const membership = await tx.circleMember.findUnique({ where: { circleId_userId: { circleId: input.circleId, userId } }, select: { role: true, status: true } });
        if (!membership || membership.status !== "ACTIVE" || !["OWNER", "MODERATOR"].includes(membership.role)) throw forbidden("Only Circle moderators can organize Circle events");
      }
    },
    publish: (tx) => tx.event.create({
      data: {
        id,
        organizerId: userId,
        circleId: input.circleId,
        title,
        slug: uniqueSlug(input.title, "event"),
        description,
        startsAt: new Date(input.startsAt),
        endsAt: input.endsAt ? new Date(input.endsAt) : undefined,
        timezone: input.timezone,
        location: input.location ? sanitizePlainText(input.location, 200) : undefined,
        meetingUrl: input.meetingUrl,
        mode: input.mode,
        capacity: input.capacity,
        tags: input.tags,
        conversation: { create: { kind: "EVENT", title, participants: { create: { userId } } } },
      },
    }),
  });
}

export async function getEvent(userId: string, eventId: string) {
  await assertModeratedSubjectVisible("EVENT", eventId);
  const restrictions = await activeRestrictionSet(eventRestrictionTypes);
  const event = await prisma.event.findFirst({
    where: { AND: [{ id: eventId }, eventVisibilityWhere(userId, restrictions)] },
    include: { organizer: { select: publicIdentitySelect }, circle: { select: { id: true, name: true } }, conversation: { select: { id: true } }, attendees: { where: { status: { in: ["RSVP", "ATTENDING"] }, user: eventActorWhere(userId, restrictions) }, include: { user: { select: publicIdentitySelect } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 201 }, _count: { select: { attendees: { where: { status: { in: ["RSVP", "ATTENDING"] }, user: eventActorWhere(userId, restrictions) } } } } },
  });
  if (!event) throw notFound("Event");
  const viewerAttendee = await prisma.eventAttendee.findUnique({ where: { eventId_userId: { eventId, userId } }, select: { status: true } });
  const owner = event.organizerId === userId;
  const viewerAttending = owner || Boolean(viewerAttendee && ["RSVP", "ATTENDING"].includes(viewerAttendee.status));
  const confirmed = await prisma.eventAttendee.count({ where: { eventId, status: { in: ["RSVP", "ATTENDING"] } } });
  return { ...event, owner, availableSpots: event.capacity === null ? null : Math.max(0, event.capacity - confirmed), isFull: event.capacity !== null && confirmed >= event.capacity, viewerStatus: viewerAttendee?.status ?? null, conversation: viewerAttending && !event.cancelledAt ? event.conversation : null, meetingUrl: viewerAttending && !event.cancelledAt ? event.meetingUrl : null, organizer: publicIdentity(event.organizer, restrictions), attendeesTruncated: event.attendees.length > 200, attendees: event.attendees.slice(0, 200).map(({ user, ...attendee }) => ({ ...attendee, user: publicIdentity(user, restrictions) })) };
}

async function lockEventRows(tx: Prisma.TransactionClient, ids: string[]) {
  if (!ids.length) return;
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Event" WHERE "id" IN (${Prisma.join([...new Set(ids)].sort())}) ORDER BY "id" FOR UPDATE`);
}

async function eligibleEventParticipantWhere(tx: Prisma.TransactionClient, event: { id: string; organizerId: string; circleId: string | null }, restrictions: ActiveRestrictionSet): Promise<Prisma.UserWhereInput | null> {
  if (restrictions.has("EVENT", event.id) || restrictions.has("USER", event.organizerId)) return null;
  if (!await tx.event.findFirst({ where: { AND: [{ id: event.id }, eventVisibilityWhere(event.organizerId, restrictions)] }, select: { id: true } })) return null;
  const circle = event.circleId ? await tx.circle.findFirst({ where: { id: event.circleId, NOT: { id: { in: [...restrictions.ids("CIRCLE")] } }, creator: eventActorWhere(event.organizerId, restrictions) }, select: { id: true, visibility: true, creatorId: true } }) : null;
  if (event.circleId && !circle) return null;
  return {
    ...eventActorWhere(event.organizerId, restrictions),
    ...(circle ? { AND: [publicActorWhere(circle.creatorId)] } : {}),
    ...(circle && circle.visibility !== "PUBLIC" ? { circleMemberships: { some: { circleId: circle.id, status: "ACTIVE" } } } : {}),
  };
}

async function promoteEventWaitlist(tx: Prisma.TransactionClient, event: { id: string; organizerId: string; circleId: string | null; title: string; capacity: number | null; conversation: { id: string } | null }) {
  const restrictions = await activeRestrictionSet(eventRestrictionTypes, tx);
  const eligible = await eligibleEventParticipantWhere(tx, event, restrictions);
  if (!eligible) return;
  const confirmed = await tx.eventAttendee.count({ where: { eventId: event.id, status: { in: ["RSVP", "ATTENDING"] } } });
  const available = event.capacity === null ? undefined : Math.max(0, event.capacity - confirmed);
  if (available === 0) return;
  const waiting = await tx.eventAttendee.findMany({ where: { eventId: event.id, status: "WAITLISTED", user: eligible }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], ...(available !== undefined ? { take: available } : {}) });
  for (const promoted of waiting) {
    const updated = await tx.eventAttendee.update({ where: { id: promoted.id }, data: { status: "RSVP" } });
    if (event.conversation) await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId: event.conversation.id, userId: promoted.userId } }, create: { conversationId: event.conversation.id, userId: promoted.userId }, update: { status: "ACTIVE", leftAt: null } });
    await createNotificationWithEvent(tx, {
      idempotencyKey: `event.rsvp.promoted:${promoted.id}:${updated.updatedAt.toISOString()}:${promoted.userId}`,
      recipientId: promoted.userId,
      actorId: null,
      type: "EVENT_RSVP_CHANGED",
      sourceType: "EVENT_ATTENDEE",
      sourceId: promoted.id,
      payload: { eventId: event.id, status: "RSVP" },
      notification: {
        type: "SYSTEM",
        title: "Your event place is confirmed",
        body: "A place opened in an event you joined. Open the event to review your confirmed attendance.",
        actionUrl: `/events/${event.id}`,
        metadata: { eventId: event.id, status: "RSVP" },
      },
    });
  }
}

/** Called only inside the membership mutation's serializable transaction. */
export async function revokePrivateCircleEventAccess(tx: Prisma.TransactionClient, circle: { id: string; visibility: CircleVisibility }, userId: string) {
  if (circle.visibility === "PUBLIC") return;
  const candidates = await tx.event.findMany({ where: { circleId: circle.id, OR: [{ attendees: { some: { userId, status: { in: ["RSVP", "ATTENDING", "WAITLISTED"] } } } }, { conversation: { participants: { some: { userId, status: "ACTIVE" } } } }] }, select: { id: true }, orderBy: { id: "asc" } });
  if (!candidates.length) return;
  await lockEventRows(tx, candidates.map(({ id }) => id));
  const events = await tx.event.findMany({ where: { id: { in: candidates.map(({ id }) => id) } }, include: { conversation: { select: { id: true } } }, orderBy: { id: "asc" } });
  const now = new Date();
  for (const event of events) {
    if (event.conversation) await tx.conversationParticipant.updateMany({ where: { conversationId: event.conversation.id, userId, status: "ACTIVE" }, data: { status: "LEFT", leftAt: now } });
    if (event.startsAt <= now || event.cancelledAt) continue;
    const attendee = await tx.eventAttendee.findUnique({ where: { eventId_userId: { eventId: event.id, userId } } });
    if (!attendee || !["RSVP", "ATTENDING", "WAITLISTED"].includes(attendee.status)) continue;
    await tx.eventAttendee.update({ where: { id: attendee.id }, data: { status: "CANCELLED" } });
    await appendEngagementEvent(tx, { idempotencyKey: `event.membership.revoked:${attendee.id}:${attendee.updatedAt.toISOString()}`, recipientId: userId, actorId: null, type: "EVENT_RSVP_CHANGED", sourceType: "EVENT_ATTENDEE", sourceId: attendee.id, payload: { eventId: event.id, status: "CANCELLED" } });
    await promoteEventWaitlist(tx, event);
  }
}

export async function updateEvent(userId: string, eventId: string, input: UpdateEventInput) {
  const operationId = crypto.randomUUID();
  await assertModeratedSubjectVisible("USER", userId);
  const restrictions = await activeRestrictionSet(eventRestrictionTypes);
  const preliminary = await prisma.event.findFirst({ where: { id: eventId, organizerId: userId, AND: [eventVisibilityWhere(userId, restrictions)] }, include: { conversation: { select: { id: true } } } });
  if (!preliminary) throw notFound("Event");
  const title = input.title === undefined ? preliminary.title : sanitizePlainText(input.title, 160);
  const description = input.description === undefined ? preliminary.description : sanitizePlainText(input.description, 5_000);
  const publishesText = input.title !== undefined || input.description !== undefined;
  const publish = async (tx: Prisma.TransactionClient) => {
    await lockEventRows(tx, [eventId]);
    await assertModeratedSubjectVisible("USER", userId, tx);
    const currentRestrictions = await activeRestrictionSet(eventRestrictionTypes, tx);
    const event = await tx.event.findFirst({ where: { id: eventId, organizerId: userId, AND: [eventVisibilityWhere(userId, currentRestrictions)] }, include: { conversation: { select: { id: true } } } });
    if (!event) throw notFound("Event");
    if (publishesText && (event.title !== preliminary.title || event.description !== preliminary.description)) {
      throw conflict("This event changed while its content was being checked. Please retry.");
    }
    if (event.cancelledAt) throw conflict("A cancelled event cannot be edited");
    if (event.startsAt <= new Date()) throw conflict("An event that has started cannot be edited");
    const startsAt = input.startsAt === undefined ? event.startsAt : new Date(input.startsAt);
    const endsAt = input.endsAt === undefined ? event.endsAt : input.endsAt ? new Date(input.endsAt) : null;
    if (startsAt <= new Date()) throw badRequest("Event start must be in the future");
    if (endsAt && endsAt <= startsAt) throw badRequest("Event end must be after its start");
    if (input.capacity != null) {
      const confirmed = await tx.eventAttendee.count({ where: { eventId, status: { in: ["RSVP", "ATTENDING"] } } });
      if (input.capacity < confirmed) throw badRequest(`Capacity cannot be less than the ${confirmed} confirmed attendees`);
    }
    const data = { ...input, title, description, startsAt, endsAt, ...(input.location !== undefined ? { location: input.location === null ? null : sanitizePlainText(input.location, 200) } : {}) };
    const changed = Object.entries(data).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(event[key as keyof typeof event]));
    if (!changed) return undefined;
    const updated = await tx.event.update({ where: { id: eventId }, data });
    if (event.conversation && title !== event.title) await tx.conversation.update({ where: { id: event.conversation.id }, data: { title } });
    const eligible = await eligibleEventParticipantWhere(tx, event, currentRestrictions);
    const attendees = eligible ? await tx.eventAttendee.findMany({ where: { eventId, userId: { not: userId }, status: { in: ["RSVP", "ATTENDING", "WAITLISTED"] }, user: eligible }, select: { userId: true } }) : [];
    await appendEngagementEvent(tx, {
      idempotencyKey: `event.updated:${eventId}:${operationId}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "EVENT_UPDATED",
      sourceType: "EVENT",
      sourceId: eventId,
      payload: { eventId },
    });
    if (attendees.length) await createNotificationsWithEvents(tx, attendees.map(({ userId: attendeeId }) => ({
      idempotencyKey: `event.updated:${eventId}:${operationId}:${attendeeId}`,
      recipientId: attendeeId,
      actorId: userId,
      type: "EVENT_UPDATED" as const,
      sourceType: "EVENT" as const,
      sourceId: eventId,
      payload: { eventId },
      notification: {
        type: "SYSTEM" as const,
        title: "Event details updated",
        body: "An event you joined has updated details. Open it to review the latest time, location, and joining information.",
        actionUrl: `/events/${eventId}`,
        metadata: { eventId },
      },
    })));
    if (input.capacity !== undefined && input.capacity !== event.capacity) await promoteEventWaitlist(tx, { ...updated, conversation: event.conversation });
    return undefined;
  };
  if (publishesText) {
    const content = `${title}\n${description}`;
    await executeModeratedMutation({
      database: { $transaction: serializableTransaction },
      evaluate: () => evaluateContent({ actorId: userId, surface: "EVENT", content, sourceId: eventId }),
      subject: { type: "EVENT", id: eventId },
      evidence: { content },
      authorize: async (tx) => {
        await assertModeratedSubjectVisible("USER", userId, tx);
        const currentRestrictions = await activeRestrictionSet(eventRestrictionTypes, tx);
        if (!await tx.event.findFirst({ where: { id: eventId, organizerId: userId, AND: [eventVisibilityWhere(userId, currentRestrictions)] }, select: { id: true } })) throw notFound("Event");
      },
      publish,
    });
  } else await serializableTransaction(publish);
  return getEvent(userId, eventId);
}

export async function cancelEvent(userId: string, eventId: string) {
  return serializableTransaction(async (tx) => {
    await lockEventRows(tx, [eventId]);
    await assertModeratedSubjectVisible("USER", userId, tx);
    const restrictions = await activeRestrictionSet(eventRestrictionTypes, tx);
    const event = await tx.event.findFirst({ where: { id: eventId, organizerId: userId, AND: [eventVisibilityWhere(userId, restrictions)] }, include: { conversation: { select: { id: true } } } });
    if (!event) throw notFound("Event");
    if (event.cancelledAt) return event;
    const cancelledAt = new Date();
    const updated = await tx.event.update({ where: { id: eventId }, data: { cancelledAt } });
    const eligible = await eligibleEventParticipantWhere(tx, event, restrictions);
    const attendees = eligible ? await tx.eventAttendee.findMany({ where: { eventId, status: { in: ["RSVP", "ATTENDING", "WAITLISTED"] }, user: eligible }, select: { userId: true } }) : [];
    await tx.eventAttendee.updateMany({ where: { eventId, status: { in: ["RSVP", "ATTENDING", "WAITLISTED"] } }, data: { status: "CANCELLED" } });
    if (event.conversation) await tx.conversationParticipant.updateMany({ where: { conversationId: event.conversation.id }, data: { status: "LEFT", leftAt: cancelledAt } });
    await appendEngagementEvent(tx, {
      idempotencyKey: `event.cancelled:${eventId}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "EVENT_CANCELLED",
      sourceType: "EVENT",
      sourceId: eventId,
      payload: { eventId },
    });
    const recipients = attendees.filter(({ userId: attendeeId }) => attendeeId !== userId);
    if (recipients.length) await createNotificationsWithEvents(tx, recipients.map(({ userId: attendeeId }) => ({
      idempotencyKey: `event.cancelled:${eventId}:${attendeeId}`,
      recipientId: attendeeId,
      actorId: userId,
      type: "EVENT_CANCELLED" as const,
      sourceType: "EVENT" as const,
      sourceId: eventId,
      payload: { eventId },
      notification: {
        type: "SYSTEM" as const,
        title: "Event cancelled",
        body: "An event you joined has been cancelled by its organizer.",
        actionUrl: `/events/${eventId}`,
        metadata: { eventId },
      },
    })));
    return updated;
  });
}

export async function rsvpEvent(userId: string, eventId: string, requestedStatus: "RSVP" | "DECLINED" | "CANCELLED") {
  await assertModeratedSubjectVisible("EVENT", eventId);
  const operationId = crypto.randomUUID();
  return serializableTransaction(async (tx) => {
    await lockEventRows(tx, [eventId]);
    await assertModeratedSubjectVisible("USER", userId, tx);
    const restrictions = await activeRestrictionSet(eventRestrictionTypes, tx);
    const event = await tx.event.findFirst({
      where: { AND: [{ id: eventId }, eventVisibilityWhere(userId, restrictions)] },
      include: {
        circle: { select: { visibility: true, members: { where: { userId, status: "ACTIVE" }, select: { id: true } } } },
        conversation: true,
      },
    });
    if (!event || event.cancelledAt || event.startsAt <= new Date()) throw notFound("Event");
    if (event.circle && event.circle.visibility !== "PUBLIC" && !event.circle.members.length) throw notFound("Event");

    const occupied = requestedStatus === "RSVP" && event.capacity
      ? await tx.eventAttendee.count({ where: { eventId, userId: { not: userId }, status: { in: ["RSVP", "ATTENDING"] } } })
      : 0;
    const status = requestedStatus === "RSVP" && event.capacity && occupied >= event.capacity ? "WAITLISTED" as const : requestedStatus;
    const now = new Date();
    const current = await tx.eventAttendee.findUnique({ where: { eventId_userId: { eventId, userId } } });
    if (current?.status === status) return current;
    const attendee = await tx.eventAttendee.upsert({ where: { eventId_userId: { eventId, userId } }, create: { eventId, userId, status }, update: { status } });
    if (event.conversation && status === "RSVP") await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId: event.conversation.id, userId } }, create: { conversationId: event.conversation.id, userId }, update: { status: "ACTIVE", leftAt: null } });
    if (event.conversation && status !== "RSVP" && event.organizerId !== userId) {
      await tx.conversationParticipant.updateMany({
        where: { conversationId: event.conversation.id, userId, status: "ACTIVE" },
        data: { status: "LEFT", leftAt: now },
      });
    }
    if (requestedStatus !== "RSVP" && event.capacity) {
      await promoteEventWaitlist(tx, event);
    }
    await tx.analyticsEvent.create({ data: { userId, type: "EVENT_RSVPED", metadata: { eventId, status } } });
    await appendEngagementEvent(tx, {
      idempotencyKey: `event.rsvp.changed:${attendee.id}:${operationId}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "EVENT_RSVP_CHANGED",
      sourceType: "EVENT_ATTENDEE",
      sourceId: attendee.id,
      payload: { eventId, status },
    });
    if (event.organizerId !== userId) await appendEngagementEvent(tx, {
      idempotencyKey: `event.rsvp.changed:${attendee.id}:${operationId}:${event.organizerId}`,
      recipientId: event.organizerId,
      actorId: userId,
      type: "EVENT_RSVP_CHANGED",
      sourceType: "EVENT_ATTENDEE",
      sourceId: attendee.id,
      payload: { eventId, status },
    });
    return attendee;
  });
}
