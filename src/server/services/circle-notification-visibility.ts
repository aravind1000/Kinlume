import { Prisma, type ModerationSubjectType } from "@prisma/client";

function unrestricted(type: ModerationSubjectType, id: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM "ContentRestriction" restriction
    WHERE restriction."active" = true
      AND restriction."subjectType"::text = ${type}
      AND restriction."subjectId" = ${id}
  )`;
}

// Mirrors publicActorWhere plus USER restrictions. Each expression is a static
// SQL column reference, never a request-supplied identifier or SQL string.
function visibleActor(id: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "User" actor
    WHERE actor."id" = ${id}
      AND actor."status" = 'ACTIVE'
      AND actor."emailVerifiedAt" IS NOT NULL
      AND actor."onboardingCompleted" = true
      AND ${unrestricted("USER", id)}
      AND NOT EXISTS (
        SELECT 1 FROM "Block" blocked
        WHERE (blocked."blockerId" = n."userId" AND blocked."blockedId" = actor."id")
          OR (blocked."blockedId" = n."userId" AND blocked."blockerId" = actor."id")
      )
      AND NOT EXISTS (
        SELECT 1 FROM "Report" report
        WHERE report."reporterId" = n."userId" AND report."reportedUserId" = actor."id"
          AND report."status" IN ('OPEN', 'REVIEWING')
          AND report."reason" IN ('HARASSMENT', 'SCAM', 'UNSAFE_BEHAVIOR', 'IMPERSONATION')
      )
  )`;
}

/**
 * Live discussion access for the notification query's `n` and optional outbox
 * `e` aliases. Apply before LIMIT/count/read updates, not after pagination.
 * Metadata retains exact source IDs when expired outbox events are removed.
 * Circle invitation/membership notices deliberately keep their existing flow.
 */
export const circleDiscussionNotificationGuard = Prisma.sql`(
  NOT (
    COALESCE(e."sourceType" IN ('CIRCLE_POST', 'CIRCLE_COMMENT'), false)
    OR COALESCE(n."type" = 'CIRCLE_ACTIVITY' AND (n."metadata" ? 'postId' OR n."metadata" ? 'commentId'), false)
  )
  OR EXISTS (
    SELECT 1 FROM "CirclePost" post
    JOIN "Circle" circle ON circle."id" = post."circleId"
    WHERE post."id" = n."metadata"->>'postId'
      AND circle."id" = n."metadata"->>'circleId'
      AND EXISTS (
        SELECT 1 FROM "CircleMember" membership
        WHERE membership."circleId" = circle."id"
          AND membership."userId" = n."userId" AND membership."status" = 'ACTIVE'
      )
      AND ${unrestricted("CIRCLE", Prisma.sql`circle."id"`)}
      AND ${unrestricted("CIRCLE_POST", Prisma.sql`post."id"`)}
      AND ${visibleActor(Prisma.sql`circle."creatorId"`)}
      AND ${visibleActor(Prisma.sql`post."authorId"`)}
      AND (
        e."id" IS NULL
        OR (e."sourceType" = 'CIRCLE_POST' AND e."sourceId" = post."id" AND n."metadata"->>'commentId' IS NULL)
        OR (e."sourceType" = 'CIRCLE_COMMENT' AND e."sourceId" = n."metadata"->>'commentId')
      )
      AND (
        (n."metadata"->>'commentId' IS NULL AND n."actorId" = post."authorId")
        OR EXISTS (
          SELECT 1 FROM "CircleComment" comment
          WHERE comment."id" = n."metadata"->>'commentId'
            AND comment."postId" = post."id" AND comment."authorId" = n."actorId"
            AND ${unrestricted("CIRCLE_COMMENT", Prisma.sql`comment."id"`)}
            AND ${visibleActor(Prisma.sql`comment."authorId"`)}
            AND (
              comment."parentId" IS NULL
              OR EXISTS (
                SELECT 1 FROM "CircleComment" parent
                WHERE parent."id" = comment."parentId" AND parent."postId" = post."id"
                  AND ${unrestricted("CIRCLE_COMMENT", Prisma.sql`parent."id"`)}
                  AND ${visibleActor(Prisma.sql`parent."authorId"`)}
              )
            )
        )
      )
  )
)`;
