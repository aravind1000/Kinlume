import { Prisma, type AccountStatus, type ModerationActionType, type ModerationSubjectType, type PrismaClient, type ReportTargetType, type UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { appendEngagementEvent, queueEmail } from "@/server/services/engagement-outbox";
import { createAppealTokenIssue } from "@/server/services/appeal-service";
import { lockAndRequireAdminElevation, lockUsersInStableOrder, type AdminElevationCredential } from "@/server/services/admin-elevation-service";

type EffectiveAccountAction = Readonly<{ type: ModerationActionType | "SUSPEND" | "BAN" }>;

export function accountStatusFromEffectiveActions(currentStatus: AccountStatus, actions: readonly EffectiveAccountAction[]): AccountStatus {
  if (currentStatus === "DELETED") return "DELETED";
  if (actions.some(({ type }) => type === "BAN")) return "BANNED";
  if (actions.some(({ type }) => type === "SUSPEND")) return "SUSPENDED";
  return "ACTIVE";
}

export function restorationTypeForAction(action: ModerationActionType): "RESTORE_ACCOUNT" | "RESTORE_CONTENT" {
  if (["SUSPEND", "BAN"].includes(action)) return "RESTORE_ACCOUNT";
  if (action === "REMOVE_CONTENT") return "RESTORE_CONTENT";
  throw new Error("Moderation action is not reversible");
}

export function mapReportTargetToSubject(targetType: ReportTargetType, targetId: string): { type: ModerationSubjectType; id: string } {
  const mapping: Partial<Record<ReportTargetType, ModerationSubjectType>> = {
    MESSAGE: "MESSAGE",
    ANONYMOUS_INTRODUCTION: "ANONYMOUS_INTRODUCTION",
    CONVERSATION: "CONVERSATION",
    POST: "POST",
    POST_COMMENT: "POST_COMMENT",
    CIRCLE_POST: "CIRCLE_POST",
    CIRCLE_COMMENT: "CIRCLE_COMMENT",
    OPPORTUNITY: "OPPORTUNITY",
    CIRCLE: "CIRCLE",
    EVENT: "EVENT",
  };
  const type = mapping[targetType];
  if (!type) throw new Error("Report is not a removable content target");
  return { type, id: targetId };
}

function assertHierarchy(actor: { id: string; role: UserRole }, target: { id: string; role: UserRole }, action: string): void {
  if (actor.id === target.id) throw forbidden("You cannot moderate your own account");
  if (actor.role === "MODERATOR") {
    if (!['FLAG', 'WARN'].includes(action)) throw forbidden("Only administrators can change account status or remove content");
    if (target.role !== "USER") throw forbidden("Moderators cannot act on equal or higher privileged accounts");
  }
  if (actor.role === "ADMIN" && target.role === "ADMIN" && ["SUSPEND", "BAN", "RESTORE", "RESTORE_ACCOUNT"].includes(action)) {
    throw forbidden("Administrators cannot change another administrator's account status");
  }
}

async function databaseNow(tx: Prisma.TransactionClient): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
  if (!(rows[0]?.now instanceof Date)) throw new Error("Database clock is unavailable");
  return rows[0].now;
}

async function currentAccountStatus(tx: Prisma.TransactionClient, targetId: string, current: AccountStatus): Promise<AccountStatus> {
  const effective = await tx.moderationAction.findMany({
    where: { targetUserId: targetId, effective: true, type: { in: ["BAN", "SUSPEND"] } },
    select: { type: true },
  });
  return accountStatusFromEffectiveActions(current, effective);
}

export async function enqueueActionNotice(
  tx: Prisma.TransactionClient,
  input: {
    actionId: string;
    actorId: string | null;
    target: { id: string; email: string };
    title: string;
    message: string;
    appealToken?: string;
    now: Date;
  },
): Promise<void> {
  await appendEngagementEvent(tx, {
    idempotencyKey: `moderation-action:${input.actionId}:notice`,
    recipientId: input.target.id,
    actorId: input.actorId,
    type: "MODERATION_NOTICE_CREATED",
    sourceType: "MODERATION_ACTION",
    sourceId: input.actionId,
    payload: { moderationActionId: input.actionId },
    occurredAt: input.now,
  });
  await queueEmail(tx, {
    idempotencyKey: `moderation-action:${input.actionId}:email`,
    recipient: input.target.email,
    recipientUserId: input.target.id,
    requestedByUserId: input.actorId,
    category: "SECURITY",
    authorizationType: "MODERATION_ACTION",
    sourceId: input.actionId,
    templateKey: "MODERATION_NOTICE",
    templateVersion: 1,
    templateData: {
      title: input.title,
      message: input.message,
      actionPath: input.appealToken ? `/appeal#token=${input.appealToken}` : "/settings?tab=privacy",
    },
  });
}

export type HumanUserActionInput = Readonly<{
  action: "SUSPEND" | "BAN" | "RESTORE" | "FLAG" | "WARN";
  reason: string;
  expiresAt?: string;
  reversesActionId?: string;
}>;

export type HumanReportActionInput = Readonly<{
  status: "REVIEWING" | "RESOLVED" | "DISMISSED";
  action?: "FLAG" | "WARN" | "SUSPEND" | "BAN" | "REMOVE_CONTENT" | "RESTORE";
  reason: string;
  reversesActionId?: string;
}>;

export async function applyUserModerationAction(
  credential: AdminElevationCredential,
  targetUserId: string,
  input: HumanUserActionInput,
  database: PrismaClient = prisma,
) {
  const reason = sanitizePlainText(input.reason, 1_000);
  return database.$transaction(async (tx) => {
    const lockedUserIds = await lockUsersInStableOrder(tx, [credential.userId, targetUserId]);
    if (!lockedUserIds.includes(targetUserId)) throw notFound("User");
    await lockAndRequireAdminElevation(tx, credential);
    const [actor, target] = await Promise.all([
      tx.user.findUnique({ where: { id: credential.userId }, select: { id: true, role: true, status: true } }),
      tx.user.findUnique({ where: { id: targetUserId }, select: { id: true, role: true, status: true, email: true } }),
    ]);
    if (!actor || actor.status !== "ACTIVE" || actor.role !== credential.role || !target) throw forbidden();
    assertHierarchy(actor, target, input.action);
    const now = await databaseNow(tx);

    if (input.action === "RESTORE") {
      if (!input.reversesActionId) throw conflict("An exact moderation action must be selected for restoration");
      const sourceLocks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "ModerationAction" WHERE "id" = ${input.reversesActionId} FOR UPDATE
      `);
      if (sourceLocks.length !== 1) throw notFound("Moderation action");
      const source = await tx.moderationAction.findUnique({ where: { id: input.reversesActionId } });
      if (!source || source.targetUserId !== target.id || !source.effective || !["SUSPEND", "BAN"].includes(source.type)) throw notFound("Moderation action");
      const reversal = await tx.moderationAction.create({
        data: {
          actorId: actor.id, targetUserId: target.id, type: "RESTORE_ACCOUNT", reason,
          memberReason: "A previous account restriction was restored after authorized review.",
          reversesActionId: source.id, idempotencyKey: `moderation-restore:${source.id}`,
        },
      });
      await tx.moderationAction.update({ where: { id: source.id }, data: { effective: false } });
      const status = await currentAccountStatus(tx, target.id, target.status);
      if (target.status !== "DELETED") await tx.user.update({ where: { id: target.id }, data: { status } });
      await tx.auditLog.create({ data: { actorId: actor.id, targetUserId: target.id, action: "ADMIN_RESTORE_ACCOUNT", entityType: "ModerationAction", entityId: reversal.id, metadata: { reversesActionId: source.id } } });
      await enqueueActionNotice(tx, { actionId: reversal.id, actorId: actor.id, target, title: "A Kinlume account restriction was restored", message: "An authorized reviewer restored a previous account restriction.", now });
      return { id: reversal.id, type: reversal.type, targetUserId: target.id, effective: reversal.effective, createdAt: reversal.createdAt };
    }

    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && (Number.isNaN(expiresAt.getTime()) || expiresAt <= now)) throw conflict("Moderation action expiry must be in the future");
    if (input.action !== "SUSPEND" && expiresAt) throw conflict("Only suspensions may expire automatically");
    const appealable = ["SUSPEND", "BAN"].includes(input.action);
    const tokenIssue = appealable ? createAppealTokenIssue(now) : null;
    const action = await tx.moderationAction.create({
      data: {
        actorId: actor.id,
        targetUserId: target.id,
        type: input.action,
        reason,
        memberReason: input.action === "BAN" ? "Your account was banned under the Kinlume safety policy." : input.action === "SUSPEND" ? "Your account was suspended under the Kinlume safety policy." : "A Kinlume safety reviewer recorded an account action.",
        expiresAt,
        appealWindowEndsAt: tokenIssue?.expiresAt,
      },
    });
    if (tokenIssue) {
      await tx.moderationAppealToken.create({ data: { actionId: action.id, userId: target.id, tokenHash: tokenIssue.tokenHash, expiresAt: tokenIssue.expiresAt } });
    }
    if (["SUSPEND", "BAN"].includes(input.action) && target.status !== "DELETED") {
      const status = input.action === "BAN" ? "BANNED" : target.status === "BANNED" ? "BANNED" : "SUSPENDED";
      await tx.user.update({ where: { id: target.id }, data: { status } });
      await tx.session.deleteMany({ where: { userId: target.id } });
    }
    await tx.auditLog.create({ data: { actorId: actor.id, targetUserId: target.id, action: `ADMIN_${input.action}`, entityType: "ModerationAction", entityId: action.id, metadata: { expiresAt: expiresAt?.toISOString() ?? null } } });
    await enqueueActionNotice(tx, {
      actionId: action.id, actorId: actor.id, target,
      title: `Kinlume moderation action: ${input.action.toLowerCase()}`,
      message: action.memberReason ?? "A Kinlume safety reviewer recorded an account action.",
      appealToken: tokenIssue?.token,
      now,
    });
    return { id: action.id, type: action.type, targetUserId: target.id, effective: action.effective, expiresAt: action.expiresAt, createdAt: action.createdAt };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function applyReportModerationDecision(
  credential: AdminElevationCredential,
  reportId: string,
  input: HumanReportActionInput,
  database: PrismaClient = prisma,
) {
  const reason = sanitizePlainText(input.reason, 1_000);
  return database.$transaction(async (tx) => {
    const candidate = await tx.report.findUnique({
      where: { id: reportId },
      select: { reportedUserId: true },
    });
    if (!candidate) throw notFound("Report");
    const lockedUsers = await lockUsersInStableOrder(tx, [credential.userId, ...(candidate.reportedUserId ? [candidate.reportedUserId] : [])]);
    if (!lockedUsers.includes(credential.userId)) throw forbidden();
    if (candidate.reportedUserId && !lockedUsers.includes(candidate.reportedUserId)) throw notFound("Report");
    await lockAndRequireAdminElevation(tx, credential);
    const reportLocks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "Report" WHERE "id" = ${reportId} FOR UPDATE
    `);
    if (reportLocks.length !== 1) throw notFound("Report");
    const [actor, report] = await Promise.all([
      tx.user.findUnique({ where: { id: credential.userId }, select: { id: true, role: true, status: true } }),
      tx.report.findUnique({
        where: { id: reportId },
        include: { reportedUser: { select: { id: true, role: true, status: true, email: true } } },
      }),
    ]);
    if (!actor || actor.status !== "ACTIVE" || actor.role !== credential.role || !report) throw forbidden();
    if (report.reportedUser) assertHierarchy(actor, report.reportedUser, input.action ?? "FLAG");
    const now = await databaseNow(tx);
    let moderationAction: { id: string; type: ModerationActionType; effective: boolean; createdAt: Date } | null = null;

    if (input.action === "RESTORE") {
      if (!input.reversesActionId) throw conflict("An exact moderation action must be selected for restoration");
      const sourceLocks = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "ModerationAction" WHERE "id" = ${input.reversesActionId} FOR UPDATE
      `);
      if (sourceLocks.length !== 1) throw notFound("Moderation action");
      const source = await tx.moderationAction.findUnique({ where: { id: input.reversesActionId } });
      if (!source || !source.effective || source.reportId !== report.id || !["SUSPEND", "BAN", "REMOVE_CONTENT"].includes(source.type)) {
        throw notFound("Moderation action");
      }
      const reversalType = restorationTypeForAction(source.type);
      const reversal = await tx.moderationAction.create({
        data: {
          actorId: actor.id,
          targetUserId: source.targetUserId,
          reportId: report.id,
          type: reversalType,
          subjectType: source.subjectType,
          subjectId: source.subjectId,
          reason,
          memberReason: "A previous moderation restriction was restored after authorized review.",
          reversesActionId: source.id,
          idempotencyKey: `moderation-report:${report.id}:restore:${source.id}`,
        },
      });
      await tx.moderationAction.update({ where: { id: source.id }, data: { effective: false } });
      if (source.type === "REMOVE_CONTENT") {
        const reversed = await tx.contentRestriction.updateMany({
          where: { removalActionId: source.id, active: true, reversalActionId: null },
          data: { active: false, reversalActionId: reversal.id, reversedAt: now },
        });
        if (reversed.count !== 1) throw conflict("The selected content restriction is no longer active");
      } else if (report.reportedUser && report.reportedUser.status !== "DELETED") {
        const status = await currentAccountStatus(tx, report.reportedUser.id, report.reportedUser.status);
        await tx.user.update({ where: { id: report.reportedUser.id }, data: { status } });
        if (status !== "ACTIVE") await tx.session.deleteMany({ where: { userId: report.reportedUser.id } });
      }
      moderationAction = reversal;
    } else if (input.action) {
      const isAccountRestriction = ["SUSPEND", "BAN"].includes(input.action);
      const isContentRestriction = input.action === "REMOVE_CONTENT";
      if ((isAccountRestriction || isContentRestriction) && !report.reportedUser) throw notFound("Reported member");
      const subject = isContentRestriction ? mapReportTargetToSubject(report.targetType, report.targetId) : null;
      if (isContentRestriction) {
        await tx.$queryRaw(Prisma.sql`
          SELECT true AS "locked" FROM pg_advisory_xact_lock(hashtextextended(${`${subject!.type}:${subject!.id}`}, 0))
        `);
        const existing = await tx.contentRestriction.findFirst({ where: { subjectType: subject!.type, subjectId: subject!.id, active: true }, select: { id: true } });
        if (existing) throw conflict("Content already has an active restriction");
      }
      const appealIssue = (isAccountRestriction || isContentRestriction) ? createAppealTokenIssue(now) : null;
      const action = await tx.moderationAction.create({
        data: {
          actorId: actor.id,
          targetUserId: report.reportedUserId,
          reportId: report.id,
          type: input.action,
          subjectType: subject?.type,
          subjectId: subject?.id,
          reason,
          memberReason: isContentRestriction
            ? "Content was removed under the Kinlume safety policy."
            : input.action === "BAN"
              ? "Your account was banned under the Kinlume safety policy."
              : input.action === "SUSPEND"
                ? "Your account was suspended under the Kinlume safety policy."
                : "A Kinlume safety reviewer recorded an action.",
          appealWindowEndsAt: appealIssue?.expiresAt,
        },
      });
      if (isContentRestriction && subject) {
        await tx.contentRestriction.create({ data: { subjectType: subject.type, subjectId: subject.id, removalActionId: action.id } });
      }
      if (appealIssue && report.reportedUserId) {
        await tx.moderationAppealToken.create({ data: { actionId: action.id, userId: report.reportedUserId, tokenHash: appealIssue.tokenHash, expiresAt: appealIssue.expiresAt } });
      }
      if (isAccountRestriction && report.reportedUser && report.reportedUser.status !== "DELETED") {
        const status = input.action === "BAN" ? "BANNED" : report.reportedUser.status === "BANNED" ? "BANNED" : "SUSPENDED";
        await tx.user.update({ where: { id: report.reportedUser.id }, data: { status } });
        await tx.session.deleteMany({ where: { userId: report.reportedUser.id } });
      }
      if (report.reportedUser) {
        await enqueueActionNotice(tx, {
          actionId: action.id,
          actorId: actor.id,
          target: report.reportedUser,
          title: `Kinlume moderation action: ${input.action.toLowerCase()}`,
          message: action.memberReason ?? "A Kinlume safety reviewer recorded an action.",
          appealToken: appealIssue?.token,
          now,
        });
      }
      moderationAction = action;
    }

    const reportStatus = input.status;
    const updated = await tx.report.update({
      where: { id: report.id },
      data: { status: reportStatus, resolvedAt: ["RESOLVED", "DISMISSED"].includes(reportStatus) ? now : null },
      select: { id: true, status: true, targetType: true, targetId: true, resolvedAt: true, updatedAt: true },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        targetUserId: report.reportedUserId,
        action: "REPORT_REVIEWED",
        entityType: "Report",
        entityId: report.id,
        metadata: { status: reportStatus, moderationActionId: moderationAction?.id ?? null, moderationActionType: moderationAction?.type ?? null },
      },
    });
    return { ...updated, moderationAction };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
