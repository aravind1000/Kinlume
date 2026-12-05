import { Prisma, ReferralStatus, VerificationTokenType } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { conflict, unauthenticated, badRequest } from "@/lib/http/errors";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { createOpaqueToken, hashOpaqueToken } from "@/lib/auth/tokens";
import { getEnv } from "@/lib/config/env";
import { lockReferralEmail, referralEmailIdentity } from "./referral-attribution";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import { queueEmail } from "./engagement-outbox";
import {
  enforceRegistrationAdmission,
  isCurrentLegalAcceptance,
  recordCurrentLegalAcceptance,
  type LegalRequestEvidence,
} from "./launch-access-service";

type RegisterInput = {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  referralCode?: string;
  invitationCode?: string;
  adultConfirmed: true;
  termsVersion: typeof CURRENT_LEGAL_DOCUMENTS.TERMS.version;
  privacyVersion: typeof CURRENT_LEGAL_DOCUMENTS.PRIVACY.version;
};

// A fixed cost-12 hash keeps unknown-account login timing close to known accounts.
const DUMMY_PASSWORD_HASH = "$2b$12$PsMolyplGNEep8pAVsTJaOd.4nFXG28GL5s6MTK.UIE.ZypNaWlEG";

type LockedTokenOwner = {
  id: string;
  email: string;
  emailVerifiedAt: Date | null;
  status: string;
  now: Date;
};

async function lockTokenOwner(tx: Prisma.TransactionClient, userId: string): Promise<LockedTokenOwner | null> {
  const rows = await tx.$queryRaw<LockedTokenOwner[]>(Prisma.sql`
    SELECT "id", "email", "emailVerifiedAt", "status"::text AS "status", clock_timestamp() AS "now"
    FROM "User"
    WHERE "id" = ${userId}
    FOR UPDATE
  `);
  return rows[0] ?? null;
}

function makeReferralCode(firstName: string): string {
  const prefix = firstName.replace(/[^a-z0-9]/gi, "").slice(0, 8).toUpperCase() || "KINLUME";
  return `${prefix}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
}

export async function registerUser(input: RegisterInput, evidence: LegalRequestEvidence) {
  if (
    input.adultConfirmed !== true
    || input.termsVersion !== CURRENT_LEGAL_DOCUMENTS.TERMS.version
    || input.privacyVersion !== CURRENT_LEGAL_DOCUMENTS.PRIVACY.version
  ) {
    throw badRequest("Confirm adult eligibility and accept the current Terms and Privacy Policy");
  }
  const identity = referralEmailIdentity(input.email);
  const passwordHash = await hashPassword(input.password);
  const verification = createOpaqueToken();

  try {
    const user = await prisma.$transaction(async (tx) => {
      await lockReferralEmail(tx, identity.hash);
      const admission = await enforceRegistrationAdmission(tx, {
        invitationCode: input.invitationCode,
        normalizedEmail: identity.email,
      });
      const existing = await tx.user.findUnique({ where: { email: identity.email }, select: { id: true } });
      if (existing) throw conflict("An account with this email already exists");
      const code = input.referralCode?.trim();
      const inviter = code
        ? await tx.user.findUnique({ where: { referralCode: code, status: "ACTIVE" }, select: { id: true } })
        : null;
      if (input.referralCode !== undefined && !inviter) throw badRequest("Referral code is invalid or unavailable");
      const created = await tx.user.create({
        data: {
          email: identity.email,
          passwordHash,
          referralCode: makeReferralCode(input.firstName),
          referredById: inviter?.id,
          profile: { create: { firstName: input.firstName, lastName: input.lastName, profileCompletion: 12 } },
          preference: { create: {} },
          notificationSetting: { create: {} },
        },
        select: {
          id: true,
          email: true,
          role: true,
          onboardingCompleted: true,
          emailVerifiedAt: true,
          referralCode: true,
          profile: { select: { firstName: true, lastName: true } },
        },
      });
      await recordCurrentLegalAcceptance(tx, created.id, evidence);
      if (admission) {
        await tx.launchInvitationRedemption.create({
          data: {
            invitationId: admission.invitationId,
            cohortId: admission.cohortId,
            userId: created.id,
            consumedAt: admission.consumedAt,
          },
        });
      }
      const verificationRecord = await tx.verificationToken.create({
        data: {
          userId: created.id,
          type: VerificationTokenType.EMAIL_VERIFICATION,
          tokenHash: verification.tokenHash,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1_000),
        },
        select: { id: true },
      });
      await tx.analyticsEvent.createMany({ data: [{ userId: created.id, type: "USER_SIGNED_UP" }, { userId: created.id, type: "ONBOARDING_STARTED" }] });
      if (inviter) {
        const pending = await tx.referral.findFirst({ where: { inviterId: inviter.id, code, invitedEmailHash: identity.hash, status: "INVITED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
        const attribution = { recipientId: created.id, status: ReferralStatus.REGISTERED, registeredAt: evidence.acceptedAt };
        if (pending) await tx.referral.update({ where: { id: pending.id }, data: attribution });
        else await tx.referral.create({ data: { ...attribution, inviterId: inviter.id, code: code! } });
      }
      await tx.referral.updateMany({ where: { invitedEmailHash: identity.hash, status: "INVITED" }, data: { status: "CANCELLED" } });
      await queueEmail(tx, {
        idempotencyKey: `email.verification:${verificationRecord.id}`,
        recipient: created.email,
        recipientUserId: created.id,
        requestedByUserId: created.id,
        category: "SECURITY",
        authorizationType: "EMAIL_VERIFICATION_TOKEN",
        sourceId: verificationRecord.id,
        templateKey: "EMAIL_VERIFICATION",
        templateVersion: 1,
        templateData: { token: verification.token },
      });
      return created;
    });

    return {
      user,
      verificationEmailQueued: true,
      ...(getEnv().NODE_ENV === "production" ? {} : { developmentVerificationToken: verification.token }),
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && (
      (error.meta?.modelName === "User" && Array.isArray(error.meta.target) && error.meta.target.length === 1 && error.meta.target[0] === "email") ||
      (error.meta?.target === "User_email_key" && (!error.meta.modelName || error.meta.modelName === "User"))
    )) {
      throw conflict("An account with this email already exists");
    }
    throw error;
  }
}

export async function authenticateUser(email: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      passwordHash: true,
      role: true,
      status: true,
      onboardingCompleted: true,
      emailVerifiedAt: true,
      adultEligibilityConfirmedAt: true,
      legalAcceptances: {
        where: {
          documentVersion: {
            OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({
              kind: document.kind,
              version: document.version,
            })),
          },
        },
        select: {
          documentVersion: {
            select: { kind: true, version: true, contentHash: true, effectiveAt: true },
          },
        },
      },
      profile: { select: { firstName: true, lastName: true, avatarUrl: true } },
    },
  });
  const valid = await verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
  // Run the constant-cost comparison for absent credentials, but never let a
  // match against the timing-only dummy hash authenticate a passwordless user.
  if (!user || !user.passwordHash || !valid) throw unauthenticated("Invalid email or password");
  if (user.status !== "ACTIVE") throw unauthenticated("This account is not active");
  await prisma.user.update({ where: { id: user.id }, data: { lastActiveAt: new Date() } });
  const legalAcceptanceCurrent = isCurrentLegalAcceptance(user);
  const {
    passwordHash: _passwordHash,
    adultEligibilityConfirmedAt: _adultEligibilityConfirmedAt,
    legalAcceptances: _legalAcceptances,
    ...safeUser
  } = user;
  void _passwordHash;
  void _adultEligibilityConfirmedAt;
  void _legalAcceptances;
  return { ...safeUser, legalAcceptanceCurrent };
}

export async function createPasswordReset(email: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) return null;
  const reset = createOpaqueToken();
  const issued = await prisma.$transaction(async (tx) => {
    const lockedUser = await lockTokenOwner(tx, user.id);
    if (!lockedUser || lockedUser.status !== "ACTIVE" || lockedUser.email !== user.email) return false;
    await tx.verificationToken.deleteMany({
      where: { userId: user.id, type: VerificationTokenType.PASSWORD_RESET, usedAt: null },
    });
    const resetRecord = await tx.verificationToken.create({
      data: {
        userId: user.id,
        type: VerificationTokenType.PASSWORD_RESET,
        tokenHash: reset.tokenHash,
        expiresAt: new Date(lockedUser.now.getTime() + 60 * 60 * 1_000),
      },
      select: { id: true },
    });
    await queueEmail(tx, {
      idempotencyKey: `email.password-reset:${resetRecord.id}`,
      recipient: lockedUser.email,
      recipientUserId: user.id,
      category: "SECURITY",
      authorizationType: "PASSWORD_RESET_TOKEN",
      sourceId: resetRecord.id,
      templateKey: "PASSWORD_RESET",
      templateVersion: 1,
      templateData: { token: reset.token },
    });
    return true;
  });
  if (!issued) return null;
  return getEnv().NODE_ENV === "production" ? null : reset.token;
}

export async function resetPassword(token: string, password: string): Promise<void> {
  const tokenHash = hashOpaqueToken(token);
  const record = await prisma.verificationToken.findUnique({ where: { tokenHash } });
  if (!record || record.type !== VerificationTokenType.PASSWORD_RESET || record.usedAt || record.expiresAt <= new Date()) {
    throw badRequest("Password reset token is invalid or expired");
  }
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const owner = await lockTokenOwner(tx, record.userId);
    if (!owner || owner.status !== "ACTIVE") throw badRequest("Password reset token is invalid or expired");
    const consumed = await tx.verificationToken.updateMany({ where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (!consumed.count) throw badRequest("Password reset token is invalid or expired");
    await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
    // Account recovery revokes device credentials as well as browser sessions;
    // a lost or compromised device must not bypass the reset afterwards.
    await tx.userPasskey.deleteMany({ where: { userId: record.userId } });
    await tx.passkeyChallenge.deleteMany({ where: { userId: record.userId } });
    await tx.session.deleteMany({ where: { userId: record.userId } });
  });
}

export async function verifyEmail(token: string): Promise<string> {
  const record = await prisma.verificationToken.findUnique({ where: { tokenHash: hashOpaqueToken(token) } });
  if (!record || record.type !== VerificationTokenType.EMAIL_VERIFICATION || record.usedAt || record.expiresAt <= new Date()) {
    throw badRequest("Email verification token is invalid or expired");
  }
  await prisma.$transaction(async (tx) => {
    const consumed = await tx.verificationToken.updateMany({ where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (!consumed.count) throw badRequest("Email verification token is invalid or expired");
    await tx.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } });
  });
  return record.userId;
}

export async function resendEmailVerification(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true } });
  if (!user) throw unauthenticated();
  if (user.emailVerifiedAt) return null;
  const verification = createOpaqueToken();
  const issued = await prisma.$transaction(async (tx) => {
    const lockedUser = await lockTokenOwner(tx, userId);
    if (!lockedUser || lockedUser.status !== "ACTIVE" || lockedUser.emailVerifiedAt) return false;
    await tx.verificationToken.deleteMany({ where: { userId, type: VerificationTokenType.EMAIL_VERIFICATION, usedAt: null } });
    const verificationRecord = await tx.verificationToken.create({
      data: { userId, type: VerificationTokenType.EMAIL_VERIFICATION, tokenHash: verification.tokenHash, expiresAt: new Date(lockedUser.now.getTime() + 24 * 60 * 60_000) },
      select: { id: true },
    });
    await queueEmail(tx, {
      idempotencyKey: `email.verification:${verificationRecord.id}`,
      recipient: lockedUser.email,
      recipientUserId: user.id,
      requestedByUserId: user.id,
      category: "SECURITY",
      authorizationType: "EMAIL_VERIFICATION_TOKEN",
      sourceId: verificationRecord.id,
      templateKey: "EMAIL_VERIFICATION",
      templateVersion: 1,
      templateData: { token: verification.token },
    });
    return true;
  });
  if (!issued) return null;
  return getEnv().NODE_ENV === "production" ? null : verification.token;
}
