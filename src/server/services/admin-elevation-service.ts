import { randomBytes } from "node:crypto";
import { Prisma, type AccountStatus, type AdminElevationScope, type UserRole } from "@prisma/client";
import type { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/config/env";
import { verifyPassword } from "@/lib/auth/password";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import { ApiError } from "@/lib/http/errors";
import { requireSession, type SessionIdentity, type SessionRole } from "@/lib/auth/session";

export const ADMIN_ELEVATION_COOKIE = "nexion_admin_step_up";
export const ADMIN_ELEVATION_MAX_AGE_SECONDS = 10 * 60;
export const elevationScopes = [
  "MODERATION_WRITE",
  "APPEAL_RESOLVE",
  "LAUNCH_ACCESS_WRITE",
  "DEAD_LETTER_RETRY",
  "ROLE_WRITE",
] as const satisfies readonly AdminElevationScope[];

export type ElevationScope = typeof elevationScopes[number];

export function stableUserLockOrder(userIds: readonly string[]): string[] {
  return [...new Set(userIds)].sort((left, right) => left.localeCompare(right));
}

export async function lockUsersInStableOrder(tx: Prisma.TransactionClient, userIds: readonly string[]): Promise<string[]> {
  const ordered = stableUserLockOrder(userIds);
  if (!ordered.length) return [];
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "User"
    WHERE "id" IN (${Prisma.join(ordered)})
    ORDER BY "id" ASC
    FOR UPDATE
  `);
  return rows.map(({ id }) => id);
}

type ElevationRecord = Readonly<{
  sessionId: string;
  userId: string;
  roleAtIssue: UserRole;
  scopes: readonly AdminElevationScope[];
  issuedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}>;

type ElevationContext = Readonly<{
  now: Date;
  sessionId: string;
  userId: string;
  role: SessionRole;
  accountStatus: AccountStatus;
  sessionExpiresAt: Date;
  requiredScope: ElevationScope;
}>;

function reauthenticationRequired(): ApiError {
  return new ApiError(401, "ADMIN_REAUTHENTICATION_REQUIRED", "Administrator reauthentication is required");
}

export function createElevationCookieOptions(environment: "development" | "test" | "production") {
  return {
    httpOnly: true as const,
    sameSite: "strict" as const,
    secure: environment === "production",
    path: "/",
    maxAge: ADMIN_ELEVATION_MAX_AGE_SECONDS,
  };
}

export function assertElevationRecord(record: ElevationRecord | null, context: ElevationContext): asserts record is ElevationRecord {
  if (
    !record
    || record.revokedAt !== null
    || record.sessionId !== context.sessionId
    || record.userId !== context.userId
    || record.roleAtIssue !== context.role
    || context.accountStatus !== "ACTIVE"
    || !["ADMIN", "MODERATOR"].includes(context.role)
    || record.issuedAt > context.now
    || record.expiresAt <= context.now
    || context.sessionExpiresAt <= context.now
    || !record.scopes.includes(context.requiredScope)
  ) {
    throw reauthenticationRequired();
  }
}

function allowedScopes(role: SessionRole): ElevationScope[] {
  return role === "ADMIN"
    ? [...elevationScopes]
    : role === "MODERATOR"
      ? ["MODERATION_WRITE", "APPEAL_RESOLVE"]
      : [];
}

export async function createAdminElevation(
  session: SessionIdentity,
  password: string,
  requestedScopes?: readonly ElevationScope[],
): Promise<{ token: string; expiresAt: Date; scopes: ElevationScope[] }> {
  if (!password || password.length > 1_024 || !["ADMIN", "MODERATOR"].includes(session.role)) throw reauthenticationRequired();
  const preliminary = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { passwordHash: true, role: true, status: true, sessions: { where: { id: session.sessionId }, select: { id: true, expires: true }, take: 1 } },
  });
  const valid = preliminary?.passwordHash ? await verifyPassword(password, preliminary.passwordHash) : false;
  if (!valid) throw reauthenticationRequired();

  const permitted = allowedScopes(session.role);
  const scopes = requestedScopes?.length ? [...new Set(requestedScopes)] : permitted;
  if (!scopes.length || scopes.some((scope) => !permitted.includes(scope))) throw reauthenticationRequired();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashOpaqueToken(token);

  const row = await prisma.$transaction(async (tx) => {
    const lockedUsers = await tx.$queryRaw<Array<{ id: string; passwordHash: string | null; role: UserRole; status: AccountStatus }>>`
      SELECT "id", "passwordHash", "role", "status" FROM "User" WHERE "id" = ${session.userId} FOR UPDATE
    `;
    const lockedSessions = await tx.$queryRaw<Array<{ id: string; expires: Date }>>`
      SELECT "id", "expires" FROM "Session" WHERE "id" = ${session.sessionId} AND "userId" = ${session.userId} FOR UPDATE
    `;
    const user = lockedUsers[0];
    const primary = lockedSessions[0];
    const nowRows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
    const now = nowRows[0]!.now;
    if (
      !user || !primary || user.passwordHash !== preliminary?.passwordHash
      || user.role !== session.role || user.status !== "ACTIVE" || primary.expires <= now
    ) throw reauthenticationRequired();
    const expiresAt = new Date(Math.min(
      now.getTime() + ADMIN_ELEVATION_MAX_AGE_SECONDS * 1_000,
      primary.expires.getTime(),
    ));
    await tx.adminElevation.updateMany({
      where: { sessionId: session.sessionId, revokedAt: null },
      data: { revokedAt: now },
    });
    return tx.adminElevation.create({
      data: {
        sessionId: session.sessionId,
        userId: session.userId,
        roleAtIssue: user.role,
        tokenHash,
        scopes,
        issuedAt: now,
        expiresAt,
      },
      select: { expiresAt: true },
    });
  });
  return { token, expiresAt: row.expiresAt, scopes };
}

export function setAdminElevationCookie(response: NextResponse, token: string): void {
  response.cookies.set(ADMIN_ELEVATION_COOKIE, token, createElevationCookieOptions(getEnv().NODE_ENV));
}

export function clearAdminElevationCookie(response: NextResponse): void {
  response.cookies.set(ADMIN_ELEVATION_COOKIE, "", {
    ...createElevationCookieOptions(getEnv().NODE_ENV),
    maxAge: 0,
    expires: new Date(0),
  });
}

export type AdminElevationCredential = Readonly<{
  tokenHash: string;
  sessionId: string;
  userId: string;
  role: SessionRole;
  requiredScope: ElevationScope;
}>;

type LockedElevationRecord = ElevationRecord & Readonly<{
  accountStatus: AccountStatus;
  currentRole: UserRole;
  sessionExpiresAt: Date;
  databaseNow: Date;
}>;

export function assertLockedElevationRecord(
  record: LockedElevationRecord | null,
  credential: AdminElevationCredential,
): asserts record is LockedElevationRecord {
  assertElevationRecord(record, {
    now: record?.databaseNow ?? new Date(0),
    sessionId: credential.sessionId,
    userId: credential.userId,
    role: record?.currentRole ?? credential.role,
    accountStatus: record?.accountStatus ?? "DELETED",
    sessionExpiresAt: record?.sessionExpiresAt ?? new Date(0),
    requiredScope: credential.requiredScope,
  });
  if (record.currentRole !== credential.role) throw reauthenticationRequired();
}

export async function requireAdminElevation(request: NextRequest, requiredScope: ElevationScope): Promise<AdminElevationCredential> {
  const session = await requireSession(request);
  const token = request.cookies.get(ADMIN_ELEVATION_COOKIE)?.value;
  if (!token || token.length > 2_048) throw reauthenticationRequired();
  const credential = { tokenHash: hashOpaqueToken(token), sessionId: session.sessionId, userId: session.userId, role: session.role, requiredScope };
  const record = await prisma.adminElevation.findUnique({
    where: { tokenHash: credential.tokenHash },
    select: { sessionId: true, userId: true, roleAtIssue: true, scopes: true, issuedAt: true, expiresAt: true, revokedAt: true, session: { select: { expires: true } }, user: { select: { status: true, role: true } } },
  });
  assertElevationRecord(record, {
    now: new Date(), sessionId: credential.sessionId, userId: credential.userId,
    role: record?.user.role ?? session.role, accountStatus: record?.user.status ?? "DELETED",
    sessionExpiresAt: record?.session.expires ?? new Date(0), requiredScope,
  });
  if (record.user.role !== session.role) throw reauthenticationRequired();
  return credential;
}

export async function lockAndRequireAdminElevation(
  tx: Prisma.TransactionClient,
  credential: AdminElevationCredential,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<LockedElevationRecord>>`
    WITH "elevationClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    SELECT e."sessionId", e."userId", e."roleAtIssue", e."scopes", e."issuedAt", e."expiresAt", e."revokedAt",
           u."status" AS "accountStatus", u."role" AS "currentRole", s."expires" AS "sessionExpiresAt",
           "elevationClock"."now" AS "databaseNow"
    FROM "AdminElevation" e
    JOIN "Session" s ON s."id" = e."sessionId" AND s."userId" = e."userId"
    JOIN "User" u ON u."id" = e."userId"
    CROSS JOIN "elevationClock"
    WHERE e."tokenHash" = ${credential.tokenHash}
    FOR UPDATE OF e, s, u
  `;
  const record = rows[0] ?? null;
  assertLockedElevationRecord(record, credential);
}
