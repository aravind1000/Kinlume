import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/config/env";
import { ApiError, badRequest, conflict, notFound, unauthenticated } from "@/lib/http/errors";
import { createOpaqueToken, hashOpaqueToken } from "@/lib/auth/tokens";
import { verifyPassword } from "@/lib/auth/password";
import { createSessionToken, persistSession, type SessionIdentity } from "@/lib/auth/session";
import { PASSKEY_CHALLENGE_SECONDS, type PasskeyCeremony } from "@/lib/auth/passkey-cookie";
import type { PasskeyAuthenticationInput, PasskeyRegistrationInput } from "@/lib/validation/passkeys";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import { isCurrentLegalAcceptance } from "./launch-access-service";

const MAX_PASSKEYS = 10;
const supportedAlgorithmIDs = [-7, -257];
const passkeySummarySelect = { id: true, name: true, createdAt: true, lastUsedAt: true, deviceType: true, backedUp: true } as const;
const publicLoginSelect = {
  id: true, email: true, role: true, status: true, emailVerifiedAt: true, onboardingCompleted: true,
  adultEligibilityConfirmedAt: true,
  legalAcceptances: {
    where: { documentVersion: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) } },
    select: { documentVersion: { select: { kind: true, version: true, contentHash: true, effectiveAt: true } } },
  },
  profile: { select: { firstName: true, lastName: true, avatarUrl: true } },
} satisfies Prisma.UserSelect;

export function passkeyRelyingParty(): { rpID: string; origin: string } {
  const url = new URL(getEnv().NEXT_PUBLIC_APP_URL);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    throw new ApiError(503, "PROVIDER_ERROR", "Passkeys require HTTPS, or http://localhost for local development");
  }
  return { rpID: url.hostname, origin: url.origin };
}

function userHandle(userId: string): Buffer<ArrayBuffer> {
  // Stable non-PII identifier, never an email address or display name.
  return createHash("sha256").update(`kinlume:passkey:${userId}`).digest();
}

function invalidCeremony(): ApiError {
  return unauthenticated("Passkey verification failed or expired. Start again, or sign in with your password.");
}

async function lockActiveOwner(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string; status: string }[]>(Prisma.sql`
    SELECT "id", "status"::text AS "status" FROM "User" WHERE "id" = ${userId} FOR UPDATE
  `);
  if (!rows[0] || rows[0].status !== "ACTIVE") throw unauthenticated("This account is not active");
}

async function requireCurrentSession(tx: Prisma.TransactionClient, session: SessionIdentity): Promise<void> {
  const valid = await tx.session.findFirst({ where: { id: session.sessionId, userId: session.userId, expires: { gt: new Date() } }, select: { id: true } });
  if (!valid) throw unauthenticated("Your session changed. Sign in again before managing passkeys.");
}

async function recheckPassword(userId: string, password: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true, status: true } });
  if (!user?.passwordHash || user.status !== "ACTIVE" || !(await verifyPassword(password, user.passwordHash))) {
    throw unauthenticated("Your current password is incorrect");
  }
  return user.passwordHash;
}

async function requireUnchangedPassword(tx: Prisma.TransactionClient, userId: string, expected: string): Promise<void> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (user?.passwordHash !== expected) throw unauthenticated("Your account changed. Sign in again before managing passkeys.");
}

async function cleanExpiredChallenges(): Promise<void> {
  const expiresAt = { lte: new Date() };
  const expired = await prisma.passkeyChallenge.findMany({ where: { expiresAt }, select: { tokenHash: true }, orderBy: { expiresAt: "asc" }, take: 200 });
  if (expired.length) await prisma.passkeyChallenge.deleteMany({ where: { tokenHash: { in: expired.map((row) => row.tokenHash) }, expiresAt } });
}

async function storeChallenge(challenge: string, purpose: PasskeyCeremony, session?: SessionIdentity, expectedPassword?: string) {
  await cleanExpiredChallenges();
  const token = createOpaqueToken();
  await prisma.$transaction(async (tx) => {
    if (session) {
      await lockActiveOwner(tx, session.userId);
      await requireCurrentSession(tx, session);
      await requireUnchangedPassword(tx, session.userId, expectedPassword!);
      await tx.passkeyChallenge.deleteMany({ where: { sessionId: session.sessionId, purpose } });
    }
    await tx.passkeyChallenge.create({ data: {
      tokenHash: token.tokenHash, challenge, purpose,
      userId: session?.userId, sessionId: session?.sessionId,
      expiresAt: new Date(Date.now() + PASSKEY_CHALLENGE_SECONDS * 1000),
    } });
  });
  return token.token;
}

async function consumeChallenge(token: string | undefined, purpose: PasskeyCeremony, session?: SessionIdentity) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/u.test(token)) throw invalidCeremony();
  const tokenHash = hashOpaqueToken(token);
  // A failed proof also burns its challenge. The atomic delete is committed
  // before expensive crypto, so parallel/replayed proofs cannot both proceed.
  return prisma.$transaction(async (tx) => {
    const record = await tx.passkeyChallenge.findUnique({ where: { tokenHash } });
    if (!record || record.purpose !== purpose || record.expiresAt <= new Date()
      || record.userId !== (session?.userId ?? null) || record.sessionId !== (session?.sessionId ?? null)) throw invalidCeremony();
    const consumed = await tx.passkeyChallenge.deleteMany({ where: { tokenHash, purpose, expiresAt: { gt: new Date() } } });
    if (consumed.count !== 1) throw invalidCeremony();
    return record.challenge;
  });
}

export async function listPasskeys(userId: string) {
  return prisma.userPasskey.findMany({ where: { userId }, select: passkeySummarySelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MAX_PASSKEYS });
}

export async function beginPasskeyRegistration(session: SessionIdentity, currentPassword: string) {
  const expectedPassword = await recheckPassword(session.userId, currentPassword);
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { email: true } });
  if (!user) throw unauthenticated();
  const credentials = await prisma.userPasskey.findMany({ where: { userId: session.userId }, select: { credentialId: true, transports: true } });
  if (credentials.length >= MAX_PASSKEYS) throw conflict("You can save up to 10 passkeys. Remove an unused one first.");
  const options = await generateRegistrationOptions({
    rpName: "Kinlume", rpID: passkeyRelyingParty().rpID,
    userName: user.email, userID: userHandle(session.userId),
    timeout: 60_000, attestationType: "none", supportedAlgorithmIDs,
    excludeCredentials: credentials.map((key) => ({ id: key.credentialId, transports: key.transports })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    extensions: { credProps: true },
  });
  const token = await storeChallenge(options.challenge, "REGISTER", session, expectedPassword);
  return { options, token };
}

export async function finishPasskeyRegistration(session: SessionIdentity, token: string | undefined, input: PasskeyRegistrationInput) {
  const challenge = await consumeChallenge(token, "REGISTER", session);
  const rp = passkeyRelyingParty();
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response, expectedChallenge: challenge, expectedOrigin: rp.origin,
      expectedRPID: rp.rpID, requireUserVerification: true, requireUserPresence: true, supportedAlgorithmIDs,
    });
  } catch { throw invalidCeremony(); }
  if (!verification.verified || !verification.registrationInfo?.userVerified) throw invalidCeremony();
  const info = verification.registrationInfo;
  try {
    return await prisma.$transaction(async (tx) => {
      await lockActiveOwner(tx, session.userId);
      await requireCurrentSession(tx, session);
      if (await tx.userPasskey.count({ where: { userId: session.userId } }) >= MAX_PASSKEYS) throw conflict("You can save up to 10 passkeys.");
      const passkey = await tx.userPasskey.create({ data: {
        userId: session.userId, credentialId: info.credential.id, userHandle: userHandle(session.userId).toString("base64url"),
        publicKey: new Uint8Array(info.credential.publicKey), counter: BigInt(info.credential.counter),
        transports: info.credential.transports ?? [], name: input.name,
        deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp,
      }, select: passkeySummarySelect });
      await tx.auditLog.create({ data: { actorId: session.userId, action: "AUTH_PASSKEY_REGISTERED", entityType: "UserPasskey", entityId: passkey.id } });
      return passkey;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw conflict("This passkey is already registered. Use a different device or passkey.");
    throw error;
  }
}

export async function beginPasskeyAuthentication() {
  const options = await generateAuthenticationOptions({ rpID: passkeyRelyingParty().rpID, timeout: 60_000, userVerification: "required" });
  const token = await storeChallenge(options.challenge, "AUTHENTICATE");
  return { options, token };
}

export async function finishPasskeyAuthentication(token: string | undefined, input: PasskeyAuthenticationInput) {
  const challenge = await consumeChallenge(token, "AUTHENTICATE");
  const passkey = await prisma.userPasskey.findUnique({ where: { credentialId: input.response.id } });
  if (!passkey || input.response.response.userHandle !== passkey.userHandle) throw invalidCeremony();
  const rp = passkeyRelyingParty();
  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response: input.response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: { id: passkey.credentialId, publicKey: new Uint8Array(passkey.publicKey), counter: Number(passkey.counter), transports: passkey.transports },
    });
  } catch { throw invalidCeremony(); }
  if (!verification.verified || !verification.authenticationInfo.userVerified
    || verification.authenticationInfo.credentialDeviceType !== passkey.deviceType) throw invalidCeremony();
  const info = verification.authenticationInfo;
  return prisma.$transaction(async (tx) => {
    await lockActiveOwner(tx, passkey.userId);
    const user = await tx.user.findUnique({ where: { id: passkey.userId }, select: publicLoginSelect });
    if (!user || user.status !== "ACTIVE") throw invalidCeremony();
    const changed = await tx.userPasskey.updateMany({ where: { id: passkey.id, userId: user.id, counter: passkey.counter }, data: {
      counter: BigInt(info.newCounter), lastUsedAt: new Date(), backedUp: info.credentialBackedUp,
    } });
    if (!changed.count) throw invalidCeremony();
    await tx.user.update({ where: { id: user.id }, data: { lastActiveAt: new Date() } });
    const sessionToken = await createSessionToken({ userId: user.id, role: user.role, emailVerified: user.emailVerifiedAt !== null, onboardingCompleted: user.onboardingCompleted });
    await persistSession(user.id, sessionToken, tx);
    await tx.auditLog.create({ data: { actorId: user.id, action: "AUTH_PASSKEY_LOGIN", entityType: "UserPasskey", entityId: passkey.id } });
    const { adultEligibilityConfirmedAt: _adult, legalAcceptances: _legal, ...safeUser } = user;
    void _adult; void _legal;
    return { user: { ...safeUser, legalAcceptanceCurrent: isCurrentLegalAcceptance(user) }, token: sessionToken };
  });
}

export async function removePasskey(session: SessionIdentity, id: string, currentPassword: string) {
  if (!id || id.length > 191) throw badRequest("Invalid passkey");
  const expectedPassword = await recheckPassword(session.userId, currentPassword);
  return prisma.$transaction(async (tx) => {
    await lockActiveOwner(tx, session.userId);
    await requireCurrentSession(tx, session);
    await requireUnchangedPassword(tx, session.userId, expectedPassword);
    const deleted = await tx.userPasskey.deleteMany({ where: { id, userId: session.userId } });
    if (!deleted.count) throw notFound("Passkey");
    // Existing sessions created with the removed credential must not remain
    // usable on another device; the password-confirmed current one is retained.
    await tx.session.deleteMany({ where: { userId: session.userId, id: { not: session.sessionId } } });
    await tx.passkeyChallenge.deleteMany({ where: { userId: session.userId } });
    await tx.auditLog.create({ data: { actorId: session.userId, action: "AUTH_PASSKEY_REMOVED", entityType: "UserPasskey", entityId: id } });
    return { deleted: true, otherSessionsRevoked: true };
  });
}
