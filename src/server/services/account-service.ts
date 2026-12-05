import { prisma } from "@/lib/db/prisma";
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { ApiError, badRequest, conflict, unauthenticated } from "@/lib/http/errors";
import { getPaymentProvider } from "@/server/providers/payment";
import { logger } from "@/lib/logging/logger";
import { runAccountDeletionCleanupWorker } from "@/server/workers/account-deletion-worker";
import { projectMessageAttachments } from "@/server/services/private-media-service";
import { projectFeedImages } from "@/server/services/feed-media-service";
import { isMessageInHistory } from "./conversation-history";

async function authenticateAccount(userId: string, password: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, passwordHash: true, status: true } });
  if (!user?.passwordHash || user.status !== "ACTIVE" || !(await verifyPassword(password, user.passwordHash))) {
    throw unauthenticated("Your current password is incorrect");
  }
  return user;
}

const ACTIVE_EMAIL_JOB_STATUSES = ["QUEUED", "DISPATCHED"] as const;
const TERMINAL_EMAIL_JOB_STATUSES = ["SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] as const;
const TERMINAL_EMAIL_DISPATCH_STATUSES = ["SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] as const;
const BLOCKING_CHECKOUT_STATUSES = ["RESERVED", "OPEN", "COMPLETED", "FAILED", "QUARANTINED"] as const;
const CHECKOUT_PREFLIGHT_TIMEOUT_MS = 12_000;

type CheckoutAttemptPreflight = Readonly<{
  id: string;
  revision: bigint;
  provider: string;
  providerCheckoutId: string | null;
  status: "RESERVED" | "OPEN" | "FAILED";
}>;

type LegacyCheckoutPreflight = Readonly<{
  id: string;
  providerCheckoutId: string;
}>;

type AccountDeletionPreflight = Readonly<{
  attempts: readonly CheckoutAttemptPreflight[];
  legacy: LegacyCheckoutPreflight | null;
}>;

function legacyCheckoutId(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = (value as Record<string, unknown>).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

async function expireProviderCheckout(providerCheckoutId: string): Promise<void> {
  const provider = getPaymentProvider();
  if (provider.name === "mock") throw conflict("Your checkout state changed. Refresh Plan settings before deleting your account.");
  const checkout = await withCheckoutPreflightDeadline(provider.getCheckout(providerCheckoutId));
  if (checkout.status === "complete") {
    throw conflict("Your payment is still being confirmed. Refresh Plan settings before deleting your account.");
  }
  if (checkout.status === "open") await withCheckoutPreflightDeadline(provider.expireCheckout(checkout.id));
}

async function withCheckoutPreflightDeadline<T>(operation: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new ApiError(503, "PROVIDER_ERROR", "Billing is temporarily unavailable. Please try again shortly.")), CHECKOUT_PREFLIGHT_TIMEOUT_MS);
    timeout.unref?.();
  });
  try {
    return await Promise.race([operation, deadline]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/**
 * Provider network I/O happens before the deletion transaction. The exact
 * durable checkout revision is then revalidated while the User row is locked.
 */
async function prepareAccountDeletionCheckout(userId: string): Promise<AccountDeletionPreflight> {
  const [attempts, pendingCheckout] = await Promise.all([
    prisma.billingCheckoutAttempt.findMany({
      where: { userId, status: { in: [...BLOCKING_CHECKOUT_STATUSES] } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, revision: true, provider: true, providerCheckoutId: true, status: true },
    }),
    prisma.auditLog.findUnique({ where: { id: `billing-checkout-${userId}` }, select: { id: true, action: true, metadata: true } }),
  ]);
  const provider = getPaymentProvider();
  const proofs: CheckoutAttemptPreflight[] = [];
  const expiredProviderIds = new Set<string>();
  for (const attempt of attempts) {
    // The query excludes terminal safe states; keep the branch explicit so a
    // future status expansion cannot accidentally turn one into a blocker.
    if (attempt.status === "EXPIRED" || attempt.status === "RECONCILED") continue;
    if (attempt.status === "COMPLETED" || attempt.status === "QUARANTINED") {
      throw conflict("Your billing state is still changing. Refresh Plan settings before deleting your account.");
    }
    if (attempt.status === "RESERVED" && !attempt.providerCheckoutId) {
      // The checkout creator may still be outside its reserve transaction.
      // Its exact-revision apply or reconciliation will make this retryable.
      throw conflict("Your billing state is still changing. Refresh Plan settings before deleting your account.");
    }
    if (attempt.status === "OPEN" && !attempt.providerCheckoutId) {
      throw conflict("Your billing state is still changing. Refresh Plan settings before deleting your account.");
    }
    if (attempt.providerCheckoutId && attempt.provider !== provider.name) {
      throw badRequest("The billing provider for your pending checkout is unavailable. Contact support before deleting your account.");
    }
    if (attempt.providerCheckoutId && !expiredProviderIds.has(attempt.providerCheckoutId)) {
      await expireProviderCheckout(attempt.providerCheckoutId);
      expiredProviderIds.add(attempt.providerCheckoutId);
    }
    proofs.push({
      id: attempt.id,
      revision: attempt.revision,
      provider: attempt.provider,
      providerCheckoutId: attempt.providerCheckoutId,
      status: attempt.status,
    });
  }

  let legacy: LegacyCheckoutPreflight | null = null;
  const legacyId = pendingCheckout?.action === "CHECKOUT_CREATED" ? legacyCheckoutId(pendingCheckout.metadata) : null;
  if (pendingCheckout?.action === "CHECKOUT_CREATED" && !legacyId) {
    throw conflict("Your billing state is still changing. Refresh Plan settings before deleting your account.");
  }
  if (legacyId) {
    if (!expiredProviderIds.has(legacyId)) await expireProviderCheckout(legacyId);
    legacy = { id: pendingCheckout!.id, providerCheckoutId: legacyId };
  }
  return { attempts: proofs, legacy };
}

async function applyAccountDeletionCheckoutPreflight(
  tx: Prisma.TransactionClient,
  userId: string,
  preflight: AccountDeletionPreflight,
  now: Date,
): Promise<void> {
  const currentAttempts = await tx.billingCheckoutAttempt.findMany({
    where: { userId, status: { in: [...BLOCKING_CHECKOUT_STATUSES] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, revision: true, provider: true, providerCheckoutId: true, status: true },
  });
  if (currentAttempts.length !== preflight.attempts.length) {
    throw conflict("Your billing state changed. Refresh Plan settings before deleting your account.");
  }
  for (const proof of preflight.attempts) {
    const current = currentAttempts.find(({ id }) => id === proof.id);
    if (
      !current
      || current.revision !== proof.revision
      || current.status !== proof.status
      || current.provider !== proof.provider
      || current.providerCheckoutId !== proof.providerCheckoutId
    ) throw conflict("Your billing state changed. Refresh Plan settings before deleting your account.");
    const expired = await tx.billingCheckoutAttempt.updateMany({
      where: { id: proof.id, revision: proof.revision, status: proof.status, providerCheckoutId: proof.providerCheckoutId },
      data: {
        status: "EXPIRED",
        revision: { increment: 1 },
        lastCheckedAt: now,
        nextCheckAt: now,
        lastErrorCode: null,
        claimId: null,
        claimHolderId: null,
        claimFencingToken: null,
        claimedAt: null,
        claimExpiresAt: null,
      },
    });
    if (expired.count !== 1) throw conflict("Your billing state changed. Refresh Plan settings before deleting your account.");
  }

  const pendingCheckout = await tx.auditLog.findUnique({
    where: { id: `billing-checkout-${userId}` },
    select: { id: true, action: true, metadata: true },
  });
  const currentLegacyId = pendingCheckout?.action === "CHECKOUT_CREATED" ? legacyCheckoutId(pendingCheckout.metadata) : null;
  if (!preflight.legacy) {
    if (pendingCheckout?.action === "CHECKOUT_CREATED") {
      throw conflict("Your billing state changed. Refresh Plan settings before deleting your account.");
    }
    return;
  }
  if (pendingCheckout?.id !== preflight.legacy.id || currentLegacyId !== preflight.legacy.providerCheckoutId) {
    throw conflict("Your billing state changed. Refresh Plan settings before deleting your account.");
  }
  const changed = await tx.auditLog.updateMany({
    where: { id: preflight.legacy.id, action: "CHECKOUT_CREATED" },
    data: { action: "CHECKOUT_EXPIRED" },
  });
  if (changed.count !== 1) throw conflict("Your billing state changed. Refresh Plan settings before deleting your account.");
}

/**
 * Remove a deleting member's event stream and make every queued email that
 * contains or was requested using their personal data permanently
 * undispatchable. Operational rows remain so dispatch membership and provider
 * idempotency history stay auditable, but their encrypted contents are erased.
 */
async function removeDurableEngagementForAccount(
  tx: Prisma.TransactionClient,
  userId: string,
  terminalAt: Date,
): Promise<void> {
  await tx.engagementEvent.deleteMany({ where: { recipientId: userId } });

  const affectedDispatchItems = await tx.emailDispatchItem.findMany({
    where: { emailJob: { OR: [{ recipientUserId: userId }, { requestedByUserId: userId }] } },
    select: { dispatchId: true },
  });
  const affectedDispatchIds = [...new Set(affectedDispatchItems.map(({ dispatchId }) => dispatchId))].sort();

  const clearedDispatchClaims = {
    claimId: null,
    claimHolderId: null,
    claimFencingToken: null,
    claimedAt: null,
    claimExpiresAt: null,
  } as const;
  const erasedDispatchData = {
    encryptedMessage: null,
    nonce: null,
    authTag: null,
    sensitiveDataExpiresAt: null,
  } as const;

  await tx.emailDispatch.updateMany({
    where: { recipientUserId: userId, status: "PENDING" },
    data: {
      status: "SUPPRESSED",
      terminalAt,
      suppressedAt: terminalAt,
      ...clearedDispatchClaims,
      ...erasedDispatchData,
    },
  });
  if (affectedDispatchIds.length > 0) {
    await tx.emailDispatch.updateMany({
      where: { id: { in: affectedDispatchIds }, status: "PENDING" },
      data: {
        status: "SUPERSEDED",
        terminalAt,
        supersededAt: terminalAt,
        ...clearedDispatchClaims,
        ...erasedDispatchData,
      },
    });
  }
  await tx.emailDispatch.updateMany({
    where: {
      OR: [
        { recipientUserId: userId },
        ...(affectedDispatchIds.length > 0 ? [{ id: { in: affectedDispatchIds } }] : []),
      ],
      status: { in: [...TERMINAL_EMAIL_DISPATCH_STATUSES] },
    },
    data: erasedDispatchData,
  });

  const erasedJobData = {
    encryptedPayload: null,
    nonce: null,
    authTag: null,
    sensitiveDataExpiresAt: null,
  } as const;
  await tx.emailJob.updateMany({
    where: { recipientUserId: userId, status: { in: [...ACTIVE_EMAIL_JOB_STATUSES] } },
    data: { status: "SUPPRESSED", terminalAt, ...erasedJobData },
  });
  // Recipient suppression wins for a job where the deleting member is both
  // requester and recipient because the first update made it terminal.
  await tx.emailJob.updateMany({
    where: { requestedByUserId: userId, status: { in: [...ACTIVE_EMAIL_JOB_STATUSES] } },
    data: { status: "SUPERSEDED", terminalAt, ...erasedJobData },
  });
  await tx.emailJob.updateMany({
    where: {
      OR: [{ recipientUserId: userId }, { requestedByUserId: userId }],
      status: { in: [...TERMINAL_EMAIL_JOB_STATUSES] },
    },
    data: erasedJobData,
  });
}

export async function changeAccountPassword(userId: string, currentPassword: string, password: string) {
  const user = await authenticateAccount(userId, currentPassword);
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const changed = await tx.user.updateMany({ where: { id: userId, passwordHash: user.passwordHash, status: "ACTIVE" }, data: { passwordHash } });
    if (!changed.count) throw conflict("Your account changed. Sign in again before changing the password.");
    await tx.session.deleteMany({ where: { userId } });
    await tx.verificationToken.deleteMany({ where: { userId, type: "PASSWORD_RESET" } });
  });
}

export async function exportAccount(userId: string, password: string) {
  await authenticateAccount(userId, password);
  const historyScope = { select: { participants: { where: { userId }, select: { historyClearedAt: true } } } } as const;
  const account = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, email: true, createdAt: true, emailVerifiedAt: true, planCode: true,
      adultEligibilityConfirmedAt: true,
      onboardingCompleted: true, discoverable: true, discoveryMode: true,
      legalAcceptances: {
        select: {
          acceptedAt: true,
          documentVersion: { select: { kind: true, version: true, effectiveAt: true } },
        },
        orderBy: [{ acceptedAt: "asc" }, { id: "asc" }],
      },
      profile: true, preference: true, notificationSetting: true, profilePrivacy: true,
      goals: { include: { goal: true } }, skills: { include: { skill: true } },
      interests: { include: { interest: true } }, needs: { include: { need: true } },
      offers: { include: { offer: true } }, intents: { include: { intent: true } },
      languages: { include: { language: true } }, locations: { include: { location: true } },
      projects: { include: { project: true } }, ownedProjects: true,
      expertProfile: { include: { services: true } },
      sentConnectionRequests: true, receivedConnectionRequests: true,
      connectionsAsA: true, connectionsAsB: true, connectionFeedback: true,
      relationshipsAsA: true, relationshipsAsB: true, matchFeedback: true,
      sentMessages: {
        include: {
          conversation: historyScope,
          replyTo: { select: { createdAt: true, deletedAt: true } },
          attachments: {
            select: {
              id: true,
              altText: true,
              position: true,
              storageObject: {
                select: {
                  id: true,
                  status: true,
                  sanitizerVersion: true,
                  sizeBytes: true,
                  width: true,
                  height: true,
                },
              },
            },
          },
        },
      },
      messageReactions: { include: { message: { select: { createdAt: true, conversation: historyScope } } } },
      createdOpportunities: true, opportunityApplications: true, opportunitySaves: true,
      createdCircles: true, circleMemberships: true, circlePosts: true, circleComments: true,
      circlePostReactions: true, circleCommentReactions: true, circlePostSaves: true,
      organizedEvents: true, eventAttendances: true,
      createdConstellations: true, constellationMemberships: true, constellationMessages: true, createdConstellationTasks: true,
      journeys: { include: { posts: true } }, journeyFollows: true,
      posts: { include: { images: { select: {
        position: true, altText: true,
        storageObject: { select: { id: true, purpose: true, status: true, sanitizerVersion: true, mimeType: true, width: true, height: true, sizeBytes: true } },
      } } } },
      postComments: true,
      postReactions: true, postCommentReactions: true, postSaves: true,
      notifications: true, submittedReports: true,
      initiatedBlocks: true, reputation: true,
      subscriptions: {
        select: {
          id: true, planId: true, billingStatus: true,
          currentPeriodStart: true, currentPeriodEnd: true, cancelAtPeriodEnd: true,
          createdAt: true, updatedAt: true, plan: { select: { code: true, name: true } },
        },
      },
      usageRecords: true,
      referrals: {
        select: {
          id: true,
          code: true,
          status: true,
          rewardType: true,
          registeredAt: true,
          onboardedAt: true,
          activatedAt: true,
          rewardedAt: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
      journeyPosts: true,
      storageObjects: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true } },
    },
  });
  if (!account) throw unauthenticated();
  const safeAccount = {
    ...account,
    posts: (Array.isArray(account.posts) ? account.posts : []).map(({ images, ...post }) => ({
      ...post, images: projectFeedImages(images ?? []),
    })),
    subscriptions: (Array.isArray(account.subscriptions) ? account.subscriptions : []).map((subscription) => ({
      id: subscription.id,
      planId: subscription.planId,
      billingStatus: subscription.billingStatus,
      currentPeriodStart: subscription.currentPeriodStart,
      currentPeriodEnd: subscription.currentPeriodEnd,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      createdAt: subscription.createdAt,
      updatedAt: subscription.updatedAt,
      plan: { code: subscription.plan.code, name: subscription.plan.name },
    })),
    sentMessages: (Array.isArray(account.sentMessages) ? account.sentMessages : [])
      .filter((message) => isMessageInHistory(message.createdAt, message.conversation?.participants[0]?.historyClearedAt))
      .map(({ conversation, replyTo, ...message }) => ({
        ...message,
        ...(message.replyToId && conversation?.participants[0]?.historyClearedAt
          && (!replyTo || replyTo.deletedAt || !isMessageInHistory(replyTo.createdAt, conversation.participants[0].historyClearedAt))
          ? { replyToId: null } : {}),
        attachments: projectMessageAttachments(message.attachments),
      })),
    messageReactions: (Array.isArray(account.messageReactions) ? account.messageReactions : [])
      .filter(({ message }) => isMessageInHistory(message.createdAt, message.conversation?.participants[0]?.historyClearedAt))
      .map(({ message, ...reaction }) => { void message; return reaction; }),
  };
  return { formatVersion: 1, exportedAt: new Date().toISOString(), account: safeAccount };
}

export async function deleteAccount(userId: string, password: string) {
  const user = await authenticateAccount(userId, password);
  const checkoutPreflight = await prepareAccountDeletionCheckout(userId);
  await prisma.$transaction(async (tx) => {
    const deletionTime = new Date();
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const subscriptions = await tx.subscription.findMany({ where: { userId } });
    if (subscriptions.some((subscription) => subscription.provider !== "mock" && !["CANCELLED", "EXPIRED"].includes(subscription.billingStatus))) {
      throw badRequest("Cancel your subscription in Plan settings and wait until it has ended before deleting your account.");
    }
    await applyAccountDeletionCheckoutPreflight(tx, userId, checkoutPreflight, deletionTime);
    const uploads = await tx.storageObject.findMany({ where: { ownerId: userId } });
    const cleanupId = randomUUID();
    const locked = await tx.user.updateMany({
      where: { id: userId, passwordHash: user.passwordHash, status: "ACTIVE" },
      data: {
        email: `deleted+${cleanupId}@deleted.invalid`,
        passwordHash: null,
        emailVerifiedAt: null,
        status: "DELETED",
        discoverable: false,
        discoveryMode: "OPTED_OUT",
        referralCode: `deleted-${cleanupId}`,
      },
    });
    if (!locked.count) throw conflict("Your account changed. Sign in again before deleting it.");
    await tx.userPasskey.deleteMany({ where: { userId } });
    await tx.passkeyChallenge.deleteMany({ where: { userId } });
    await tx.session.deleteMany({ where: { userId } });
    await tx.verificationToken.deleteMany({ where: { userId } });
    await tx.profile.updateMany({ where: { userId }, data: { avatarStorageObjectId: null, avatarUrl: null } });
    // Revoke every private-media handle in the same commit that makes the
    // account inaccessible. Provider I/O remains delegated to fenced workers.
    await tx.messageAttachment.updateMany({ where: { storageObject: { ownerId: userId } }, data: { storageObjectId: null } });
    await tx.postImage.deleteMany({ where: { storageObject: { ownerId: userId } } });
    await tx.storageObject.updateMany({
      where: { ownerId: userId },
      data: {
        status: "DELETE_PENDING",
        deleteRequestedAt: deletionTime,
        nextAttemptAt: deletionTime,
        expiresAt: null,
        claimId: null,
        claimFencingToken: null,
        claimExpiresAt: null,
      },
    });
    const cleanup = await tx.accountDeletionCleanup.create({
      data: {
        id: cleanupId,
        userId,
        storageObjects: {
          create: uploads.map((upload) => ({
            storageObjectId: upload.id,
            provider: upload.provider,
            objectKey: upload.objectKey,
          })),
        },
      },
      select: { id: true },
    });
    await tx.accountDeletionCleanup.update({ where: { id: cleanup.id }, data: { inventorySealedAt: deletionTime } });
    // Container FKs use SetNull. Remove owned group chats explicitly so they
    // cannot outlive deleted communities with their title or shared messages.
    await tx.conversation.deleteMany({ where: { OR: [
      { circle: { creatorId: userId } }, { event: { organizerId: userId } },
      { constellation: { creatorId: userId } },
    ] } });
    await tx.conversation.updateMany({ where: { kind: { in: ["DIRECT", "ANONYMOUS"] }, participants: { some: { userId } } }, data: { status: "ARCHIVED", title: null } });
    await removeDurableEngagementForAccount(tx, userId, deletionTime);
    // These records use SetNull on user deletion; remove personal payloads explicitly.
    await tx.aIRequest.deleteMany({ where: { userId } });
    await tx.emailDelivery.deleteMany({ where: { userId } });
    await tx.analyticsEvent.deleteMany({ where: { userId } });
    await tx.circlePostReaction.deleteMany({ where: { userId } });
    await tx.circleCommentReaction.deleteMany({ where: { userId } });
    await tx.circlePostSave.deleteMany({ where: { userId } });
    await tx.postReaction.deleteMany({ where: { userId } });
    await tx.postCommentReaction.deleteMany({ where: { userId } });
    await tx.postSave.deleteMany({ where: { userId } });
    await tx.notification.deleteMany({ where: { actorId: userId } });
    await tx.project.deleteMany({ where: { creatorId: userId } });
    await tx.auditLog.create({ data: {
      actorId: userId,
      targetUserId: userId,
      action: "ACCOUNT_DELETION_COMMITTED",
      entityType: "AccountDeletionCleanup",
      entityId: cleanup.id,
    } });
  }, { timeout: 60_000 });
  try {
    await runAccountDeletionCleanupWorker({ onlyUserId: userId, maxJobs: 1, maxObjectsPerJob: 4 });
  } catch {
    // Deletion is already committed and the durable inventory is the source of
    // truth. A scheduled worker will retry without exposing provider details.
    logger.warn("account.deletion.cleanup_deferred", { userId });
  }
}
