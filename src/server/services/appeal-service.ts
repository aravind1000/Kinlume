import { createHash, randomBytes } from "node:crypto";
import { Prisma, type ModerationActionType, type PrismaClient, type UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import { conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { appendEngagementEvent, queueEmail } from "@/server/services/engagement-outbox";
import { lockAndRequireAdminElevation, lockUsersInStableOrder, type AdminElevationCredential } from "@/server/services/admin-elevation-service";

type AppealableAction = Readonly<{
  type: ModerationActionType | string;
  effective: boolean;
  appealWindowEndsAt: Date | null;
  targetUserId: string | null;
}>;

export function assertAppealEligibility(action: AppealableAction, appellantId: string, now = new Date()): void {
  if (
    !["SUSPEND", "BAN", "REMOVE_CONTENT"].includes(action.type)
    || !action.effective
    || !action.appealWindowEndsAt
    || action.appealWindowEndsAt <= now
    || action.targetUserId !== appellantId
  ) throw notFound("Appealable action");
}

export function assertAppealCanBeResolved(
  action: Readonly<{ actionType: ModerationActionType | string; actionActorId: string | null; targetRole: UserRole }>,
  actor: Readonly<{ userId: string; role: UserRole }>,
): void {
  if (action.actionActorId === actor.userId) throw forbidden("The original moderation actor cannot resolve this appeal");
  if (action.actionType === "BAN" && actor.role !== "ADMIN") throw forbidden("Only administrators can resolve ban appeals");
  if (actor.role === "MODERATOR" && action.targetRole !== "USER") throw forbidden("Moderators cannot resolve appeals for privileged accounts");
  if (!["ADMIN", "MODERATOR"].includes(actor.role)) throw forbidden("Elevated access is required");
}

export function createSafeAppealReceipt(
  memberId: string,
  actionId: string,
  randomMaterial: () => string = () => randomBytes(24).toString("base64url"),
): string {
  return `apr_${createHash("sha256").update("nexion:appeal-receipt:v1\0").update(memberId).update("\0").update(actionId).update("\0").update(randomMaterial()).digest("base64url").slice(0, 32)}`;
}

const APPEAL_WINDOW_MS = 30 * 24 * 60 * 60_000;

export type AppealTokenIssue = Readonly<{ token: string; tokenHash: string; expiresAt: Date }>;

export function createAppealTokenIssue(now = new Date()): AppealTokenIssue {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashOpaqueToken(token), expiresAt: new Date(now.getTime() + APPEAL_WINDOW_MS) };
}

type AppealSummaryRow = {
  id: string;
  safeReceipt: string;
  memberReason: string;
  status: string;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedById?: string | null;
  action: { type: ModerationActionType; memberReason: string | null; createdAt: Date; expiresAt: Date | null; appealWindowEndsAt: Date | null };
};

function appealSummary(row: AppealSummaryRow) {
  return {
    receipt: row.safeReceipt,
    actionCategory: row.action.type,
    reason: row.action.memberReason ?? "A Kinlume safety policy was applied to this account or content.",
    actionDate: row.action.createdAt,
    actionExpiresAt: row.action.expiresAt,
    appealWindowEndsAt: row.action.appealWindowEndsAt,
    status: row.status,
    submittedAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  };
}

export async function submitModerationAppeal(input: {
  token?: string;
  actionId?: string;
  appellantId?: string | null;
  reason: string;
}, database: PrismaClient = prisma) {
  const memberReason = sanitizePlainText(input.reason, 2_000);
  if (memberReason.length < 10) throw notFound("Appealable action");
  const tokenHash = input.token ? hashOpaqueToken(input.token) : null;

  return database.$transaction(async (tx) => {
    let actionId = input.actionId ?? null;
    let appellantId = input.appellantId ?? null;
    let tokenId: string | null = null;
    if (tokenHash) {
      const tokenLocks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "ModerationAppealToken" WHERE "tokenHash" = ${tokenHash} FOR UPDATE
      `);
      if (tokenLocks.length !== 1) throw notFound("Appealable action");
      const token = await tx.moderationAppealToken.findUnique({
        where: { tokenHash },
        select: { id: true, actionId: true, userId: true, expiresAt: true, consumedAt: true, appealId: true },
      });
      if (!token) throw notFound("Appealable action");
      if (token.consumedAt && token.appealId) {
        const retry = await tx.moderationAppeal.findUnique({ where: { id: token.appealId }, include: { action: true } });
        if (!retry) throw notFound("Appealable action");
        return appealSummary(retry);
      }
      const clock = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
      if (token.consumedAt || token.expiresAt <= clock[0]!.now || !token.userId) throw notFound("Appealable action");
      tokenId = token.id;
      actionId = token.actionId;
      appellantId = token.userId;
    }
    if (!actionId || !appellantId || (input.appellantId && input.appellantId !== appellantId)) throw notFound("Appealable action");

    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ModerationAction" WHERE "id" = ${actionId} FOR UPDATE`);
    const action = await tx.moderationAction.findUnique({ where: { id: actionId } });
    const clock = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
    if (!action) throw notFound("Appealable action");
    assertAppealEligibility(action, appellantId, clock[0]!.now);

    const existing = await tx.moderationAppeal.findFirst({
      where: { actionId, appellantId, status: "OPEN" },
      include: { action: true },
    });
    if (existing) {
      if (tokenId) await tx.moderationAppealToken.update({ where: { id: tokenId }, data: { consumedAt: clock[0]!.now, appealId: existing.id } });
      return appealSummary(existing);
    }
    const appeal = await tx.moderationAppeal.create({
      data: { actionId, appellantId, memberReason, safeReceipt: createSafeAppealReceipt(appellantId, actionId) },
      include: { action: true },
    });
    if (tokenId) await tx.moderationAppealToken.update({ where: { id: tokenId }, data: { consumedAt: clock[0]!.now, appealId: appeal.id } });
    await tx.report.updateMany({ where: { id: action.reportId ?? "", status: { in: ["OPEN", "REVIEWING", "RESOLVED"] } }, data: { status: "APPEALED" } });
    await tx.auditLog.create({ data: { actorId: appellantId, targetUserId: appellantId, action: "MODERATION_APPEAL_CREATED", entityType: "ModerationAppeal", entityId: appeal.id, metadata: { actionType: action.type } } });
    return appealSummary(appeal);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function listMemberAppeals(appellantId: string, database: PrismaClient = prisma) {
  const rows = await database.moderationAppeal.findMany({
    where: { appellantId }, include: { action: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100,
  });
  return rows.map(appealSummary);
}

export async function listModerationAppeals(database: PrismaClient = prisma) {
  const rows = await database.moderationAppeal.findMany({
    include: { action: true }, orderBy: [{ status: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 100,
  });
  return rows.map((row) => ({ caseId: row.id, ...appealSummary(row), claimed: Boolean(row.resolvedById) }));
}

export async function getModerationAppealCase(
  reviewer: Readonly<{ userId: string; role: UserRole }>,
  caseId: string,
  database: PrismaClient = prisma,
) {
  if (!["ADMIN", "MODERATOR"].includes(reviewer.role)) throw forbidden();
  const row = await database.moderationAppeal.findUnique({ where: { id: caseId }, include: { action: true } });
  if (!row) throw notFound("Appeal case");
  return {
    caseId: row.id,
    ...appealSummary(row),
    claimed: Boolean(row.resolvedById),
    claimedByYou: row.resolvedById === reviewer.userId,
  };
}

export async function claimModerationAppealCase(
  reviewer: Readonly<{ userId: string; role: UserRole }>,
  caseId: string,
  database: PrismaClient = prisma,
) {
  if (!["ADMIN", "MODERATOR"].includes(reviewer.role)) throw forbidden();
  return database.$transaction(async (tx) => {
    const candidate = await tx.moderationAppeal.findUnique({
      where: { id: caseId },
      select: { action: { select: { targetUserId: true } } },
    });
    if (!candidate?.action.targetUserId) throw notFound("Appeal case");
    const lockedUsers = await lockUsersInStableOrder(tx, [reviewer.userId, candidate.action.targetUserId]);
    if (!lockedUsers.includes(reviewer.userId) || !lockedUsers.includes(candidate.action.targetUserId)) throw notFound("Appeal case");
    const appealLocks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "ModerationAppeal" WHERE "id" = ${caseId} FOR UPDATE
    `);
    if (appealLocks.length !== 1) throw notFound("Appeal case");
    const [actor, appeal] = await Promise.all([
      tx.user.findUnique({ where: { id: reviewer.userId }, select: { id: true, role: true, status: true } }),
      tx.moderationAppeal.findUnique({
        where: { id: caseId },
        include: { action: { include: { targetUser: { select: { role: true } } } } },
      }),
    ]);
    if (!actor || actor.status !== "ACTIVE" || actor.role !== reviewer.role || !appeal || appeal.status !== "OPEN" || !appeal.action.targetUser) throw notFound("Appeal case");
    assertAppealCanBeResolved(
      { actionType: appeal.action.type, actionActorId: appeal.action.actorId, targetRole: appeal.action.targetUser.role },
      reviewer,
    );
    if (appeal.resolvedById && appeal.resolvedById !== reviewer.userId) throw conflict("Appeal case is already claimed");
    const updated = appeal.resolvedById
      ? appeal
      : await tx.moderationAppeal.update({ where: { id: appeal.id }, data: { resolvedById: reviewer.userId }, include: { action: true } });
    if (!appeal.resolvedById) {
      await tx.auditLog.create({
        data: { actorId: reviewer.userId, targetUserId: appeal.action.targetUserId, action: "MODERATION_APPEAL_CLAIMED", entityType: "ModerationAppeal", entityId: appeal.id },
      });
    }
    return { caseId: updated.id, ...appealSummary(updated), claimed: true, claimedByYou: true };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function resolveModerationAppeal(
  credential: AdminElevationCredential,
  appealId: string,
  input: { decision: "UPHOLD" | "OVERTURN"; reason: string },
  database: PrismaClient = prisma,
) {
  const resolutionReason = sanitizePlainText(input.reason, 2_000);
  if (resolutionReason.length < 10) throw conflict("A complete resolution reason is required");
  return database.$transaction(async (tx) => {
    const candidate = await tx.moderationAppeal.findUnique({
      where: { id: appealId },
      select: { action: { select: { targetUserId: true } } },
    });
    if (!candidate?.action.targetUserId) throw notFound("Appeal");
    const lockedUserIds = await lockUsersInStableOrder(tx, [credential.userId, candidate.action.targetUserId]);
    if (!lockedUserIds.includes(candidate.action.targetUserId)) throw notFound("Appeal");
    await lockAndRequireAdminElevation(tx, credential);
    const appealLocks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "ModerationAppeal" WHERE "id" = ${appealId} FOR UPDATE
    `);
    if (appealLocks.length !== 1) throw notFound("Appeal");
    const appeal = await tx.moderationAppeal.findUnique({
      where: { id: appealId },
      include: { action: { include: { targetUser: { select: { id: true, role: true, status: true, email: true } } } } },
    });
    if (!appeal || appeal.status !== "OPEN" || !appeal.action.targetUser) throw notFound("Appeal");
    if (appeal.resolvedById && appeal.resolvedById !== credential.userId) throw conflict("Appeal case is assigned to another reviewer");
    const actionLocks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "ModerationAction" WHERE "id" = ${appeal.action.id} FOR UPDATE
    `);
    if (actionLocks.length !== 1) throw notFound("Appeal");
    assertAppealCanBeResolved({ actionType: appeal.action.type, actionActorId: appeal.action.actorId, targetRole: appeal.action.targetUser.role }, { userId: credential.userId, role: credential.role });
    const clock = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
    const now = clock[0]!.now;
    let reversalId: string | null = null;
    if (input.decision === "OVERTURN") {
      const reversalType = appeal.action.type === "REMOVE_CONTENT" ? "RESTORE_CONTENT" : "RESTORE_ACCOUNT";
      const reversal = await tx.moderationAction.create({
        data: {
          actorId: credential.userId,
          targetUserId: appeal.action.targetUserId,
          reportId: appeal.action.reportId,
          type: reversalType,
          subjectType: appeal.action.subjectType,
          subjectId: appeal.action.subjectId,
          reason: resolutionReason,
          memberReason: "The appealed moderation action was overturned after independent review.",
          reversesActionId: appeal.action.id,
          idempotencyKey: `moderation-appeal:${appeal.id}:overturn`,
        },
      });
      reversalId = reversal.id;
      await tx.moderationAction.update({ where: { id: appeal.action.id }, data: { effective: false } });
      if (appeal.action.type === "REMOVE_CONTENT") {
        await tx.contentRestriction.updateMany({ where: { removalActionId: appeal.action.id, active: true }, data: { active: false, reversalActionId: reversal.id, reversedAt: now } });
      } else if (appeal.action.targetUser.status !== "DELETED") {
        const effective = await tx.moderationAction.findMany({
          where: { targetUserId: appeal.action.targetUserId, effective: true, type: { in: ["BAN", "SUSPEND"] } },
          select: { type: true },
        });
        const status = effective.some(({ type }) => type === "BAN") ? "BANNED" : effective.some(({ type }) => type === "SUSPEND") ? "SUSPENDED" : "ACTIVE";
        await tx.user.update({ where: { id: appeal.action.targetUserId! }, data: { status } });
        if (status !== "ACTIVE") await tx.session.deleteMany({ where: { userId: appeal.action.targetUserId! } });
      }
    }
    const updated = await tx.moderationAppeal.update({
      where: { id: appeal.id },
      data: { status: input.decision === "UPHOLD" ? "UPHELD" : "OVERTURNED", resolvedById: credential.userId, resolutionReason, resolvedAt: now },
      include: { action: true },
    });
    await tx.auditLog.create({
      data: { actorId: credential.userId, targetUserId: appeal.action.targetUserId, action: `MODERATION_APPEAL_${input.decision}`, entityType: "ModerationAppeal", entityId: appeal.id, metadata: { actionId: appeal.action.id, reversalId } },
    });
    await appendEngagementEvent(tx, {
      idempotencyKey: `moderation-appeal:${appeal.id}:${input.decision.toLowerCase()}`,
      recipientId: appeal.action.targetUserId!, actorId: credential.userId,
      type: "MODERATION_NOTICE_CREATED", sourceType: "MODERATION_ACTION", sourceId: reversalId ?? appeal.action.id,
      payload: { moderationActionId: reversalId ?? appeal.action.id }, occurredAt: now,
    });
    const sourceActionId = reversalId ?? appeal.action.id;
    await queueEmail(tx, {
      idempotencyKey: `moderation-appeal-email:${appeal.id}:${input.decision.toLowerCase()}`,
      recipient: appeal.action.targetUser.email,
      recipientUserId: appeal.action.targetUserId,
      requestedByUserId: reversalId ? credential.userId : appeal.action.actorId ?? credential.userId,
      category: "SECURITY",
      authorizationType: "MODERATION_ACTION",
      sourceId: sourceActionId,
      templateKey: "MODERATION_NOTICE",
      templateVersion: 1,
      templateData: {
        title: "Your Kinlume appeal was reviewed",
        message: input.decision === "UPHOLD" ? "The moderation action was upheld after independent review." : "The moderation action was overturned after independent review.",
        actionPath: "/appeal",
      },
    });
    return appealSummary(updated);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
