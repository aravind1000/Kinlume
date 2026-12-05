import { Prisma, type ModerationReviewStatus, type PrismaClient, type UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import {
  lockAndRequireAdminElevation,
  lockUsersInStableOrder,
  type AdminElevationCredential,
} from "@/server/services/admin-elevation-service";
import { createAppealTokenIssue } from "@/server/services/appeal-service";
import { enqueueActionNotice } from "@/server/services/moderation-admin-service";
import { decryptModerationEvidence, getModerationEvidenceKeyring } from "@/server/services/moderation-evidence-crypto";

type Reviewer = Readonly<{ userId: string; role: UserRole }>;

function assertReviewerRole(role: UserRole): void {
  if (!["ADMIN", "MODERATOR"].includes(role)) throw forbidden();
}

async function databaseNow(tx: Prisma.TransactionClient): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
  if (!(rows[0]?.now instanceof Date)) throw new Error("Database clock is unavailable");
  return rows[0].now;
}

const reviewSummarySelect = {
  id: true,
  subjectType: true,
  status: true,
  assignedToId: true,
  claimedAt: true,
  createdAt: true,
  updatedAt: true,
  check: { select: { surface: true, decision: true, confidence: true } },
  report: { select: { reason: true } },
} satisfies Prisma.ModerationReviewSelect;

type ReviewSummaryRow = Prisma.ModerationReviewGetPayload<{ select: typeof reviewSummarySelect }>;

export function projectModerationReviewSummary(row: ReviewSummaryRow, reviewerId: string) {
  return {
    caseId: row.id,
    subjectType: row.subjectType,
    surface: row.check?.surface ?? null,
    trigger: row.check?.decision ?? (row.report ? "REPORT" : "UNKNOWN"),
    confidence: row.check?.confidence ?? null,
    reportCategory: row.report?.reason ?? null,
    status: row.status,
    claimed: Boolean(row.assignedToId),
    claimedByYou: row.assignedToId === reviewerId,
    claimedAt: row.claimedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listModerationReviews(
  reviewer: Reviewer,
  input: { status?: ModerationReviewStatus; limit?: number } = {},
  database: PrismaClient = prisma,
) {
  assertReviewerRole(reviewer.role);
  const rows = await database.moderationReview.findMany({
    where: input.status ? { status: input.status } : undefined,
    select: reviewSummarySelect,
    orderBy: [{ status: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    take: Math.min(100, Math.max(1, input.limit ?? 50)),
  });
  return rows.map((row) => projectModerationReviewSummary(row, reviewer.userId));
}

export async function getModerationReviewCase(reviewer: Reviewer, caseId: string, database: PrismaClient = prisma) {
  assertReviewerRole(reviewer.role);
  return database.$transaction(async (tx) => {
    const [actor, review] = await Promise.all([
      tx.user.findUnique({ where: { id: reviewer.userId }, select: { id: true, role: true, status: true } }),
      tx.moderationReview.findUnique({
        where: { id: caseId },
        include: {
          check: { select: { surface: true, decision: true, confidence: true, labels: true, createdAt: true } },
          report: { select: { reason: true, createdAt: true } },
          evidenceItems: { where: { expiresAt: { gt: new Date() } }, orderBy: { createdAt: "asc" }, take: 20 },
        },
      }),
    ]);
    if (!actor || actor.status !== "ACTIVE" || actor.role !== reviewer.role || !review) throw notFound("Moderation case");
    const assigned = review.assignedToId === reviewer.userId;
    let evidence: Array<{ purpose: string; content: string; context?: string }> = [];
    if (assigned && review.evidenceItems.length) {
      const keyring = getModerationEvidenceKeyring();
      evidence = review.evidenceItems.map((item) => ({
        purpose: item.purpose,
        ...decryptModerationEvidence(keyring, {
          evidenceId: item.id,
          subjectType: item.subjectType,
          subjectId: item.subjectId,
          purpose: item.purpose,
          cryptoVersion: item.cryptoVersion,
          keyId: item.encryptionKeyId,
          ciphertext: item.ciphertext,
          nonce: item.nonce,
          authTag: item.authTag,
        }),
      }));
      await tx.auditLog.create({
        data: { actorId: reviewer.userId, action: "MODERATION_EVIDENCE_ACCESSED", entityType: "ModerationReview", entityId: review.id, metadata: { evidenceCount: evidence.length } },
      });
    }
    return {
      caseId: review.id,
      subjectType: review.subjectType,
      surface: review.check?.surface ?? null,
      trigger: review.check?.decision ?? (review.report ? "REPORT" : "UNKNOWN"),
      confidence: review.check?.confidence ?? null,
      labels: assigned ? review.check?.labels ?? [] : [],
      reportCategory: review.report?.reason ?? null,
      status: review.status,
      claimed: Boolean(review.assignedToId),
      claimedByYou: assigned,
      claimedAt: review.claimedAt,
      createdAt: review.createdAt,
      updatedAt: review.updatedAt,
      evidence: assigned ? evidence : null,
    };
  });
}

export async function claimModerationReviewCase(reviewer: Reviewer, caseId: string, database: PrismaClient = prisma) {
  assertReviewerRole(reviewer.role);
  return database.$transaction(async (tx) => {
    const candidate = await tx.moderationReview.findUnique({ where: { id: caseId }, select: { check: { select: { actorId: true } } } });
    if (!candidate) throw notFound("Moderation case");
    const contentActorId = candidate.check?.actorId ?? null;
    const lockedUsers = await lockUsersInStableOrder(tx, [reviewer.userId, ...(contentActorId ? [contentActorId] : [])]);
    if (!lockedUsers.includes(reviewer.userId)) throw forbidden();
    const locks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "ModerationReview" WHERE "id" = ${caseId} FOR UPDATE`);
    if (locks.length !== 1) throw notFound("Moderation case");
    const [actor, review] = await Promise.all([
      tx.user.findUnique({ where: { id: reviewer.userId }, select: { id: true, role: true, status: true } }),
      tx.moderationReview.findUnique({ where: { id: caseId }, select: reviewSummarySelect }),
    ]);
    if (!actor || actor.status !== "ACTIVE" || actor.role !== reviewer.role || !review || !["OPEN", "CLAIMED"].includes(review.status)) throw notFound("Moderation case");
    if (review.assignedToId && review.assignedToId !== reviewer.userId) throw conflict("Moderation case is already claimed");
    if (review.assignedToId === reviewer.userId) return projectModerationReviewSummary(review, reviewer.userId);
    const now = await databaseNow(tx);
    const updated = await tx.moderationReview.update({
      where: { id: review.id }, data: { status: "CLAIMED", assignedToId: reviewer.userId, claimedAt: now }, select: reviewSummarySelect,
    });
    await tx.auditLog.create({ data: { actorId: reviewer.userId, action: "MODERATION_REVIEW_CLAIMED", entityType: "ModerationReview", entityId: review.id } });
    return projectModerationReviewSummary(updated, reviewer.userId);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function decideModerationReviewCase(
  credential: AdminElevationCredential,
  caseId: string,
  input: { decision: "DISMISS" | "REMOVE"; reason: string },
  database: PrismaClient = prisma,
) {
  const reason = sanitizePlainText(input.reason, 1_000);
  return database.$transaction(async (tx) => {
    const candidate = await tx.moderationReview.findUnique({ where: { id: caseId }, select: { check: { select: { actorId: true } } } });
    if (!candidate) throw notFound("Moderation case");
    const contentActorId = candidate.check?.actorId ?? null;
    const lockedUsers = await lockUsersInStableOrder(tx, [credential.userId, ...(contentActorId ? [contentActorId] : [])]);
    if (!lockedUsers.includes(credential.userId)) throw forbidden();
    await lockAndRequireAdminElevation(tx, credential);
    const locks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "ModerationReview" WHERE "id" = ${caseId} FOR UPDATE`);
    if (locks.length !== 1) throw notFound("Moderation case");
    const [actor, review] = await Promise.all([
      tx.user.findUnique({ where: { id: credential.userId }, select: { id: true, role: true, status: true } }),
      tx.moderationReview.findUnique({
        where: { id: caseId },
        include: { check: true },
      }),
    ]);
    if (!actor || actor.status !== "ACTIVE" || actor.role !== credential.role || !review || !["OPEN", "CLAIMED"].includes(review.status)) throw notFound("Moderation case");
    if (review.assignedToId && review.assignedToId !== actor.id) throw conflict("Moderation case is assigned to another reviewer");
    if (input.decision === "REMOVE" && actor.role === "MODERATOR" && contentActorId) {
      const target = await tx.user.findUnique({ where: { id: contentActorId }, select: { role: true } });
      if (!target || target.role !== "USER") throw forbidden("Moderators cannot remove privileged-user content");
    }
    const now = await databaseNow(tx);
    let resolutionActionId: string | null = null;
    if (input.decision === "REMOVE") {
      await tx.$queryRaw(Prisma.sql`SELECT true AS "locked" FROM pg_advisory_xact_lock(hashtextextended(${`${review.subjectType}:${review.subjectId}`}, 0))`);
      const existing = await tx.contentRestriction.findFirst({ where: { subjectType: review.subjectType, subjectId: review.subjectId, active: true }, select: { id: true } });
      if (existing) throw conflict("Content already has an active restriction");
      const appealIssue = contentActorId ? createAppealTokenIssue(now) : null;
      const action = await tx.moderationAction.create({
        data: {
          actorId: actor.id,
          targetUserId: contentActorId,
          reportId: review.reportId,
          type: "REMOVE_CONTENT",
          subjectType: review.subjectType,
          subjectId: review.subjectId,
          reason,
          memberReason: "Content was removed under the Kinlume safety policy.",
          appealWindowEndsAt: appealIssue?.expiresAt,
        },
      });
      resolutionActionId = action.id;
      await tx.contentRestriction.create({ data: { subjectType: review.subjectType, subjectId: review.subjectId, removalActionId: action.id } });
      if (appealIssue && contentActorId) {
        await tx.moderationAppealToken.create({ data: { actionId: action.id, userId: contentActorId, tokenHash: appealIssue.tokenHash, expiresAt: appealIssue.expiresAt } });
        const target = await tx.user.findUnique({ where: { id: contentActorId }, select: { id: true, email: true } });
        if (target) await enqueueActionNotice(tx, { actionId: action.id, actorId: actor.id, target, title: "Kinlume content moderation action", message: action.memberReason!, appealToken: appealIssue.token, now });
      }
    }
    const updated = await tx.moderationReview.update({
      where: { id: review.id },
      data: { status: input.decision === "REMOVE" ? "RESOLVED" : "DISMISSED", assignedToId: actor.id, claimedAt: review.claimedAt ?? now, resolvedAt: now, resolutionActionId },
      select: reviewSummarySelect,
    });
    await tx.auditLog.create({
      data: { actorId: actor.id, targetUserId: contentActorId, action: `MODERATION_REVIEW_${input.decision}`, entityType: "ModerationReview", entityId: review.id, metadata: { resolutionActionId } },
    });
    return projectModerationReviewSummary(updated, actor.id);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
