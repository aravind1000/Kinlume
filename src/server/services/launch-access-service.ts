import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/config/env";
import { CURRENT_LEGAL_DOCUMENTS, hasCurrentLegalDocumentIdentity } from "@/lib/legal";
import { ApiError, badRequest, conflict, notFound } from "@/lib/http/errors";
import { normalizeEmail } from "@/lib/security/sanitize";
import type {
  CreateLaunchCohortInput,
  CreateLaunchInvitationInput,
} from "@/lib/validation/launch-access";
import { lockAndRequireAdminElevation, type AdminElevationCredential } from "@/server/services/admin-elevation-service";

export const INVALID_LAUNCH_INVITATION_MESSAGE = "Registration is unavailable or this invitation cannot be used";
export const LEGAL_EVIDENCE_FORMAT_VERSION = 1;
export const LEGAL_EVIDENCE_KEY_VERSION = 1;
export const LAUNCH_INVITATION_EMAIL_KEY_VERSION = 1;

const launchCohortAdminSelect = {
  id: true,
  name: true,
  capacity: true,
  usedCount: true,
  startsAt: true,
  endsAt: true,
  closedAt: true,
  createdAt: true,
} satisfies Prisma.LaunchCohortSelect;

const launchInvitationAdminSelect = {
  id: true,
  cohortId: true,
  emailHash: true,
  expiresAt: true,
  revokedAt: true,
  maxUses: true,
  usedCount: true,
  createdAt: true,
  cohort: {
    select: {
      capacity: true,
      usedCount: true,
      startsAt: true,
      endsAt: true,
      closedAt: true,
    },
  },
} satisfies Prisma.LaunchInvitationSelect;

type LaunchCohortAdminRow = Prisma.LaunchCohortGetPayload<{ select: typeof launchCohortAdminSelect }>;
type LaunchInvitationAdminRow = Prisma.LaunchInvitationGetPayload<{ select: typeof launchInvitationAdminSelect }>;

type LegalAcceptanceState = {
  adultEligibilityConfirmedAt: Date | null;
  legalAcceptances: Array<{
    documentVersion: {
      kind: unknown;
      version: string;
      contentHash: string;
      effectiveAt: Date | string;
    };
  }>;
};

export type LegalRequestEvidence = {
  acceptedAt: Date;
  ipHash: string | null;
  userAgentHash: string | null;
  evidenceFormatVersion: number;
  evidenceKeyVersion: number;
};

const currentDocuments = Object.values(CURRENT_LEGAL_DOCUMENTS);

export function generateLaunchInvitationCode(): string {
  // 256 random bits keeps every generated bearer compatible with the shared
  // registration validator while exceeding the 192-bit launch minimum.
  return randomBytes(32).toString("base64url");
}

export function digestLaunchInvitationCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

function hmacDigest(domain: string, value: string, secret: string): string {
  return createHmac("sha256", secret).update(`${domain}:v1\0`, "utf8").update(value, "utf8").digest("hex");
}

export function hashLaunchInvitationEmail(normalizedEmail: string, secret = getEnv().LAUNCH_INVITATION_HMAC_SECRET): string {
  return hmacDigest("launch-invitation-email", normalizeEmail(normalizedEmail), secret);
}

export function hashLegalEvidence(kind: "ip" | "user-agent", value: string, secret = getEnv().LEGAL_EVIDENCE_HMAC_SECRET): string {
  const bounded = value.slice(0, kind === "user-agent" ? 512 : 128);
  return hmacDigest(`legal-evidence-${kind}`, bounded, secret);
}

export function legalRequestEvidence(request: Request, acceptedAt = new Date()): LegalRequestEvidence {
  const userAgent = request.headers.get("user-agent")?.slice(0, 512) ?? "";
  return {
    acceptedAt,
    // A canonical trusted proxy/client-address resolver is not configured.
    // Caller-controlled forwarding headers are deliberately ignored.
    ipHash: null,
    userAgentHash: userAgent ? hashLegalEvidence("user-agent", userAgent) : null,
    evidenceFormatVersion: LEGAL_EVIDENCE_FORMAT_VERSION,
    evidenceKeyVersion: LEGAL_EVIDENCE_KEY_VERSION,
  };
}

export function isCurrentLegalAcceptance(state: LegalAcceptanceState): boolean {
  if (!state.adultEligibilityConfirmedAt) return false;
  return currentDocuments.every((document) => state.legalAcceptances.some(({ documentVersion }) => (
    documentVersion.kind === document.kind && hasCurrentLegalDocumentIdentity(documentVersion)
  )));
}

async function currentLegalDocumentRows(tx: Prisma.TransactionClient) {
  const rows = await tx.legalDocumentVersion.findMany({
    where: {
      OR: currentDocuments.map((document) => ({ kind: document.kind, version: document.version })),
    },
    select: { id: true, kind: true, version: true, contentHash: true, effectiveAt: true },
  });
  if (
    rows.length !== currentDocuments.length
    || !currentDocuments.every((document) => rows.some((row) => row.kind === document.kind && hasCurrentLegalDocumentIdentity(row)))
  ) {
    throw new ApiError(503, "PROVIDER_ERROR", "Registration is temporarily unavailable");
  }
  return rows;
}

export async function recordCurrentLegalAcceptance(
  tx: Prisma.TransactionClient,
  userId: string,
  evidence: LegalRequestEvidence,
): Promise<void> {
  const documents = await currentLegalDocumentRows(tx);
  await tx.user.updateMany({
    where: { id: userId, adultEligibilityConfirmedAt: null },
    data: { adultEligibilityConfirmedAt: evidence.acceptedAt },
  });
  await tx.legalAcceptance.createMany({
    data: documents.map((document) => ({
      userId,
      documentVersionId: document.id,
      acceptedAt: evidence.acceptedAt,
      ipHash: evidence.ipHash,
      userAgentHash: evidence.userAgentHash,
      evidenceFormatVersion: evidence.evidenceFormatVersion,
      evidenceKeyVersion: evidence.evidenceKeyVersion,
    })),
    skipDuplicates: true,
  });
}

export async function acceptCurrentLegalDocuments(userId: string, evidence: LegalRequestEvidence) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "User" WHERE "id" = ${userId} AND "status" = 'ACTIVE' FOR UPDATE
    `);
    if (locked.length !== 1) throw new ApiError(401, "UNAUTHENTICATED", "Authentication required");
    await recordCurrentLegalAcceptance(tx, userId, evidence);
    const member = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { emailVerifiedAt: true, onboardingCompleted: true },
    });
    return {
      accepted: true,
      nextPath: !member.emailVerifiedAt ? "/verify-email" : member.onboardingCompleted ? "/home" : "/onboarding",
    } as const;
  });
}

function invitationUnavailable(): never {
  throw badRequest(INVALID_LAUNCH_INVITATION_MESSAGE);
}

function equalDigest(first: string, second: string): boolean {
  const left = Buffer.from(first, "hex");
  const right = Buffer.from(second, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function consumeLaunchInvitation(
  tx: Prisma.TransactionClient,
  input: { code: string; normalizedEmail: string },
): Promise<{ invitationId: string; cohortId: string; consumedAt: Date }> {
  if (getEnv().REGISTRATION_MODE !== "invitation-only") invitationUnavailable();
  const codeHash = digestLaunchInvitationCode(input.code);
  const preliminary = await tx.launchInvitation.findUnique({ where: { codeHash }, select: { id: true, cohortId: true } });
  if (!preliminary) invitationUnavailable();

  const cohortLock = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "LaunchCohort" WHERE "id" = ${preliminary.cohortId} FOR UPDATE
  `);
  if (cohortLock.length !== 1) invitationUnavailable();
  const invitationLock = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "LaunchInvitation" WHERE "id" = ${preliminary.id} AND "cohortId" = ${preliminary.cohortId} FOR UPDATE
  `);
  if (invitationLock.length !== 1) invitationUnavailable();

  // The request evidence timestamp may predate password hashing or a lock
  // wait. Admission must therefore be decided by PostgreSQL's wall clock only
  // after both capacity-bearing rows are locked.
  const databaseClock = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`
    SELECT clock_timestamp() AS "now"
  `);
  const admissionTime = databaseClock[0]?.now;
  if (!(admissionTime instanceof Date) || Number.isNaN(admissionTime.getTime())) invitationUnavailable();

  const invitation = await tx.launchInvitation.findUnique({
    where: { id: preliminary.id },
    include: { cohort: true },
  });
  if (!invitation || invitation.cohortId !== preliminary.cohortId) invitationUnavailable();
  const cohort = invitation.cohort;
  if (
    getEnv().REGISTRATION_MODE !== "invitation-only"
    || cohort.closedAt
    || cohort.startsAt > admissionTime
    || (cohort.endsAt !== null && cohort.endsAt <= admissionTime)
    || cohort.usedCount >= cohort.capacity
    || invitation.revokedAt
    || (invitation.expiresAt !== null && invitation.expiresAt <= admissionTime)
    || invitation.usedCount >= invitation.maxUses
  ) invitationUnavailable();

  if (invitation.emailHash !== null) {
    if (invitation.emailHashKeyVersion !== LAUNCH_INVITATION_EMAIL_KEY_VERSION) invitationUnavailable();
    const suppliedEmailHash = hashLaunchInvitationEmail(input.normalizedEmail);
    if (!equalDigest(invitation.emailHash, suppliedEmailHash)) invitationUnavailable();
  }

  await tx.launchCohort.update({ where: { id: cohort.id }, data: { usedCount: { increment: 1 } } });
  await tx.launchInvitation.update({ where: { id: invitation.id }, data: { usedCount: { increment: 1 } } });
  return { invitationId: invitation.id, cohortId: cohort.id, consumedAt: admissionTime };
}

export async function enforceRegistrationAdmission(
  tx: Prisma.TransactionClient,
  input: { invitationCode?: string; normalizedEmail: string },
): Promise<{ invitationId: string; cohortId: string; consumedAt: Date } | null> {
  const mode = getEnv().REGISTRATION_MODE;
  if (mode === "closed") invitationUnavailable();
  if (mode === "open") return null;
  if (!input.invitationCode) invitationUnavailable();
  return consumeLaunchInvitation(tx, { code: input.invitationCode, normalizedEmail: input.normalizedEmail });
}

export async function getRegistrationStatus(now = new Date()) {
  const mode = getEnv().REGISTRATION_MODE;
  let catalogReady = true;
  try {
    await prisma.$transaction((tx) => currentLegalDocumentRows(tx));
  } catch {
    catalogReady = false;
  }

  let registrationAvailable = mode === "open" && catalogReady;
  if (mode === "invitation-only" && catalogReady) {
    const availability = await prisma.$queryRaw<Array<{ available: boolean }>>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1
        FROM "LaunchCohort" AS cohort
        INNER JOIN "LaunchInvitation" AS invitation
          ON invitation."cohortId" = cohort."id"
        WHERE cohort."closedAt" IS NULL
          AND cohort."startsAt" <= ${now}
          AND (cohort."endsAt" IS NULL OR cohort."endsAt" > ${now})
          AND cohort."usedCount" < cohort."capacity"
          AND invitation."revokedAt" IS NULL
          AND (invitation."expiresAt" IS NULL OR invitation."expiresAt" > ${now})
          AND invitation."usedCount" < invitation."maxUses"
      ) AS "available"
    `);
    registrationAvailable = availability[0]?.available === true;
  }

  return {
    mode,
    registrationAvailable,
    invitationRequired: mode === "invitation-only",
    legalDocuments: {
      terms: {
        version: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
        effectiveAt: CURRENT_LEGAL_DOCUMENTS.TERMS.effectiveAt,
      },
      privacy: {
        version: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
        effectiveAt: CURRENT_LEGAL_DOCUMENTS.PRIVACY.effectiveAt,
      },
    },
  } as const;
}

function cohortStatus(row: Pick<LaunchCohortAdminRow, "capacity" | "usedCount" | "startsAt" | "endsAt" | "closedAt">, now: Date) {
  if (row.closedAt) return "CLOSED" as const;
  if (row.startsAt > now) return "UPCOMING" as const;
  if (row.endsAt !== null && row.endsAt <= now) return "ENDED" as const;
  if (row.usedCount >= row.capacity) return "EXHAUSTED" as const;
  return "ACTIVE" as const;
}

function cohortAdminDto(row: LaunchCohortAdminRow, now: Date) {
  return {
    id: row.id,
    name: row.name,
    capacity: row.capacity,
    usedCount: row.usedCount,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    closedAt: row.closedAt,
    createdAt: row.createdAt,
    status: cohortStatus(row, now),
  };
}

function invitationStatus(row: LaunchInvitationAdminRow, now: Date) {
  if (row.revokedAt) return "REVOKED" as const;
  if (row.expiresAt !== null && row.expiresAt <= now) return "EXPIRED" as const;
  if (row.usedCount >= row.maxUses) return "EXHAUSTED" as const;
  const parentStatus = cohortStatus(row.cohort, now);
  if (parentStatus !== "ACTIVE") return `COHORT_${parentStatus}` as const;
  return "ACTIVE" as const;
}

function invitationAdminDto(row: LaunchInvitationAdminRow, now: Date) {
  return {
    id: row.id,
    cohortId: row.cohortId,
    emailBound: row.emailHash !== null,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    createdAt: row.createdAt,
    status: invitationStatus(row, now),
  };
}

function boundedAdminListLimit(limit: number): number {
  if (!Number.isSafeInteger(limit)) return 50;
  return Math.min(100, Math.max(1, limit));
}

export async function createLaunchCohort(credential: AdminElevationCredential, input: CreateLaunchCohortInput, now = new Date()) {
  const startsAt = new Date(input.startsAt);
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  return prisma.$transaction(async (tx) => {
    await lockAndRequireAdminElevation(tx, credential);
    const cohort = await tx.launchCohort.create({
      data: {
        name: input.name,
        capacity: input.capacity,
        startsAt,
        endsAt,
      },
      select: launchCohortAdminSelect,
    });
    await tx.auditLog.create({
      data: {
        actorId: credential.userId,
        action: "LAUNCH_COHORT_CREATED",
        entityType: "LaunchCohort",
        entityId: cohort.id,
        metadata: {
          name: input.name,
          capacity: input.capacity,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt?.toISOString() ?? null,
        },
      },
    });
    return cohortAdminDto(cohort, now);
  });
}

export async function listLaunchCohorts(limit = 50, now = new Date()) {
  const cohorts = await prisma.launchCohort.findMany({
    select: launchCohortAdminSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: boundedAdminListLimit(limit),
  });
  return cohorts.map((cohort) => cohortAdminDto(cohort, now));
}

export async function closeLaunchCohort(credential: AdminElevationCredential, cohortId: string, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    await lockAndRequireAdminElevation(tx, credential);
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "LaunchCohort" WHERE "id" = ${cohortId} FOR UPDATE
    `);
    if (locked.length !== 1) throw notFound("Launch cohort");

    const existing = await tx.launchCohort.findUnique({
      where: { id: cohortId },
      select: launchCohortAdminSelect,
    });
    if (!existing) throw notFound("Launch cohort");
    if (existing.closedAt) return cohortAdminDto(existing, now);

    const cohort = await tx.launchCohort.update({
      where: { id: cohortId },
      data: { closedAt: now },
      select: launchCohortAdminSelect,
    });
    await tx.auditLog.create({
      data: {
        actorId: credential.userId,
        action: "LAUNCH_COHORT_CLOSED",
        entityType: "LaunchCohort",
        entityId: cohort.id,
        metadata: { closedAt: now.toISOString() },
      },
    });
    return cohortAdminDto(cohort, now);
  });
}

export async function createLaunchInvitation(credential: AdminElevationCredential, input: CreateLaunchInvitationInput, now = new Date()) {
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt !== null && expiresAt <= now) throw badRequest("Invitation expiry must be in the future");

  const code = generateLaunchInvitationCode();
  const codeHash = digestLaunchInvitationCode(code);
  const emailHash = input.email ? hashLaunchInvitationEmail(input.email) : null;
  const invitation = await prisma.$transaction(async (tx) => {
    await lockAndRequireAdminElevation(tx, credential);
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "LaunchCohort" WHERE "id" = ${input.cohortId} FOR UPDATE
    `);
    if (locked.length !== 1) throw notFound("Launch cohort");

    const cohort = await tx.launchCohort.findUnique({
      where: { id: input.cohortId },
      select: launchCohortAdminSelect,
    });
    if (!cohort) throw notFound("Launch cohort");
    if (cohortStatus(cohort, now) !== "ACTIVE") throw conflict("Launch cohort is not active");
    if (expiresAt !== null && cohort.endsAt !== null && expiresAt > cohort.endsAt) {
      throw badRequest("Invitation expiry cannot be after the cohort end time");
    }

    const createdInvitation = await tx.launchInvitation.create({
      data: {
        cohortId: input.cohortId,
        codeHash,
        emailHash,
        emailHashKeyVersion: emailHash === null ? null : LAUNCH_INVITATION_EMAIL_KEY_VERSION,
        expiresAt,
        maxUses: input.maxUses,
      },
      select: launchInvitationAdminSelect,
    });
    await tx.auditLog.create({
      data: {
        actorId: credential.userId,
        action: "LAUNCH_INVITATION_CREATED",
        entityType: "LaunchInvitation",
        entityId: createdInvitation.id,
        metadata: {
          cohortId: input.cohortId,
          emailBound: emailHash !== null,
          expiresAt: expiresAt?.toISOString() ?? null,
          maxUses: input.maxUses,
        },
      },
    });
    return invitationAdminDto(createdInvitation, now);
  });
  return { code, invitation };
}

export async function listLaunchInvitations(cohortId?: string, limit = 50, now = new Date()) {
  const invitations = await prisma.launchInvitation.findMany({
    where: cohortId ? { cohortId } : undefined,
    select: launchInvitationAdminSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: boundedAdminListLimit(limit),
  });
  return invitations.map((invitation) => invitationAdminDto(invitation, now));
}

export async function revokeLaunchInvitation(credential: AdminElevationCredential, invitationId: string, now = new Date()) {
  const preliminary = await prisma.launchInvitation.findUnique({
    where: { id: invitationId },
    select: { id: true, cohortId: true },
  });
  if (!preliminary) throw notFound("Launch invitation");

  return prisma.$transaction(async (tx) => {
    await lockAndRequireAdminElevation(tx, credential);
    const cohortLock = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "LaunchCohort" WHERE "id" = ${preliminary.cohortId} FOR UPDATE
    `);
    if (cohortLock.length !== 1) throw notFound("Launch cohort");
    const invitationLock = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "LaunchInvitation" WHERE "id" = ${preliminary.id} AND "cohortId" = ${preliminary.cohortId} FOR UPDATE
    `);
    if (invitationLock.length !== 1) throw notFound("Launch invitation");

    const existing = await tx.launchInvitation.findUnique({
      where: { id: preliminary.id },
      select: launchInvitationAdminSelect,
    });
    if (!existing || existing.cohortId !== preliminary.cohortId) throw notFound("Launch invitation");
    if (existing.revokedAt) return invitationAdminDto(existing, now);

    const invitation = await tx.launchInvitation.update({
      where: { id: existing.id },
      data: { revokedAt: now },
      select: launchInvitationAdminSelect,
    });
    await tx.auditLog.create({
      data: {
        actorId: credential.userId,
        action: "LAUNCH_INVITATION_REVOKED",
        entityType: "LaunchInvitation",
        entityId: invitation.id,
        metadata: { cohortId: invitation.cohortId, revokedAt: now.toISOString() },
      },
    });
    return invitationAdminDto(invitation, now);
  });
}
