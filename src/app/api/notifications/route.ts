import { Prisma, type NotificationType } from "@prisma/client";
import { z } from "zod";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { boundedInt, enforceSameOrigin, parseJson } from "@/lib/security/request";
import { prisma } from "@/lib/db/prisma";
import { projectAnonymousNotification } from "@/server/services/anonymous-introduction-policy";
import { moderationEngagementSourcePairs } from "@/server/services/moderation-projection-service";
import { circleDiscussionNotificationGuard } from "@/server/services/circle-notification-visibility";
import { badRequest } from "@/lib/http/errors";
import { notificationInboxCategories, type NotificationInboxCategory } from "@/domain/notification-inbox";

const readSchema = z.object({
  ids: z.array(z.string().min(1).max(128)).min(1).max(100).optional(),
  all: z.boolean().optional(),
  read: z.boolean().optional(),
}).strict().refine((value) => value.all ? !value.ids && value.read !== false : Boolean(value.ids?.length), "Provide notification IDs or all=true; mark-all only marks as read");

const cursorSchema = z.object({ id: z.string().min(1).max(128), at: z.string().datetime() }).strict();
function parseCursor(value: string | null) {
  if (!value) return null;
  try {
    if (value.length > 512 || !/^[\w-]+$/.test(value)) throw new Error("Invalid cursor");
    return cursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch { throw badRequest("Notification cursor is invalid"); }
}

type PublicNotificationRow = Readonly<{
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  actionUrl: string | null;
  readAt: Date | null;
  createdAt: Date;
}>;

const exactSourceRestriction = Prisma.join(moderationEngagementSourcePairs.map(({ sourceType, subjectType }) => Prisma.sql`
  (e."sourceType" = ${sourceType} AND r."subjectType"::text = ${subjectType} AND r."subjectId" = e."sourceId")
`), " OR ");

// Notifications are projected against current restrictions at read time, not
// only at enqueue time. The metadata clauses cover indirect sources such as an
// RSVP row whose parent Event was removed. Anonymous message events deliberately
// carry no message ID, so a restricted message conservatively suppresses queued
// events for that anonymous conversation.
const visibleNotificationGuard = Prisma.sql`
  n."type" <> 'MESSAGE'::"NotificationType" AND
  ${circleDiscussionNotificationGuard} AND
  NOT EXISTS (
    SELECT 1
    FROM "ContentRestriction" r
    WHERE r."active" = true
      AND (
        (${exactSourceRestriction})
        OR (r."subjectType" = 'USER'::"ModerationSubjectType" AND r."subjectId" = n."actorId")
        OR (r."subjectType" = 'PROFILE_GRAPH'::"ModerationSubjectType" AND r."subjectId" = n."actorId")
        OR (r."subjectType" = 'PROFILE'::"ModerationSubjectType" AND EXISTS (
          SELECT 1 FROM "Profile" p WHERE p."id" = r."subjectId" AND p."userId" = n."actorId"
        ))
        OR (r."subjectType" = 'CONNECTION_REQUEST'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'requestId')
        OR (r."subjectType" = 'CONVERSATION'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'conversationId')
        OR (r."subjectType" = 'MESSAGE'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'messageId' AND COALESCE(e."eventType", '') NOT LIKE 'CONSTELLATION_MESSAGE%')
        OR (r."subjectType" = 'ANONYMOUS_INTRODUCTION'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'anonymousIntroductionId')
        OR (r."subjectType" = 'OPPORTUNITY'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'opportunityId')
        OR (r."subjectType" = 'OPPORTUNITY_APPLICATION'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'applicationId')
        OR (r."subjectType" = 'CIRCLE'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'circleId')
        OR (r."subjectType" = 'CIRCLE_POST'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'postId')
        OR (r."subjectType" = 'CIRCLE_COMMENT'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'commentId')
        OR (r."subjectType" = 'EVENT'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'eventId')
        OR (r."subjectType" = 'CONSTELLATION'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'constellationId')
        OR (r."subjectType" = 'CONSTELLATION_MESSAGE'::"ModerationSubjectType" AND r."subjectId" = n."metadata"->>'messageId' AND COALESCE(e."eventType", '') LIKE 'CONSTELLATION_MESSAGE%')
        OR (r."subjectType" = 'MESSAGE'::"ModerationSubjectType" AND e."sourceType" = 'CONVERSATION' AND EXISTS (
          SELECT 1 FROM "Message" m WHERE m."id" = r."subjectId" AND m."conversationId" = e."sourceId"
        ))
      )
  )
`;

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const limit = boundedInt(request.nextUrl.searchParams.get("limit"), 30, 1, 100);
  const read = request.nextUrl.searchParams.get("read") ?? "all";
  const category = request.nextUrl.searchParams.get("category") ?? "all";
  if (!["all", "unread"].includes(read)) throw badRequest("Unknown notification read filter");
  if (category !== "all" && !Object.hasOwn(notificationInboxCategories, category)) throw badRequest("Unknown notification category");
  const cursor = parseCursor(request.nextUrl.searchParams.get("cursor"));
  const readFilter = read === "unread" ? Prisma.sql`AND n."readAt" IS NULL` : Prisma.empty;
  const categoryFilter = category === "all" ? Prisma.empty : Prisma.sql`AND n."type"::text IN (${Prisma.join([...notificationInboxCategories[category as Exclude<NotificationInboxCategory, "all">]])})`;
  const cursorFilter = cursor ? Prisma.sql`AND (n."createdAt", n."id") < (${cursor.at}::timestamp, ${cursor.id})` : Prisma.empty;
  const [notifications, unreadCount] = await Promise.all([
    prisma.$queryRaw<PublicNotificationRow[]>(Prisma.sql`
      SELECT n."id", n."type", n."title", n."body", n."actionUrl", n."readAt", n."createdAt"
      FROM "Notification" n
      LEFT JOIN "EngagementEvent" e ON e."idempotencyKey" = n."idempotencyKey" AND e."recipientId" = n."userId"
      WHERE n."userId" = ${session.userId} AND ${visibleNotificationGuard} ${readFilter} ${categoryFilter} ${cursorFilter}
      ORDER BY n."createdAt" DESC, n."id" DESC
      LIMIT ${limit + 1}
    `),
    prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS "count"
      FROM "Notification" n
      LEFT JOIN "EngagementEvent" e ON e."idempotencyKey" = n."idempotencyKey" AND e."recipientId" = n."userId"
      WHERE n."userId" = ${session.userId} AND n."readAt" IS NULL AND ${visibleNotificationGuard}
    `).then((rows) => rows[0]?.count ?? 0),
  ]);
  const page = notifications.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = notifications.length > limit && last
    ? Buffer.from(JSON.stringify({ id: last.id, at: last.createdAt.toISOString() })).toString("base64url") : null;
  return ok({ notifications: page.map(projectAnonymousNotification), unreadCount, nextCursor });
});

export const PATCH = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const input = await parseJson(request, readSchema);
  const requestedIds = input.all ? Prisma.empty : Prisma.sql`AND n."id" IN (${Prisma.join([...new Set(input.ids ?? [])])})`;
  const read = input.read !== false;
  const previousState = read ? Prisma.sql`AND n."readAt" IS NULL` : Prisma.sql`AND n."readAt" IS NOT NULL`;
  const updated = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    UPDATE "Notification" target
    SET "readAt" = ${read ? Prisma.sql`(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')` : Prisma.sql`NULL`}
    WHERE target."id" IN (
      SELECT n."id"
      FROM "Notification" n
      LEFT JOIN "EngagementEvent" e ON e."idempotencyKey" = n."idempotencyKey" AND e."recipientId" = n."userId"
      WHERE n."userId" = ${session.userId} ${previousState} ${requestedIds} AND ${visibleNotificationGuard}
    )
    RETURNING target."id"
  `);
  return ok({ updated: updated.length });
});
