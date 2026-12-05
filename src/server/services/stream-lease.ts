import { createHmac } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/config/env";
import { ApiError } from "@/lib/http/errors";

type LeaseOwnership = Readonly<{
  connectionId: string;
  userId: string;
  sessionId: string;
}>;

type AcquireStreamLeaseInput = LeaseOwnership & Readonly<{
  ipKey: string;
  scope: string;
  ttlMs: number;
  maxPerUser: number;
  maxPerIp: number;
}>;

type RenewStreamLeaseInput = LeaseOwnership & Readonly<{ ttlMs: number }>;

type LeaseTransaction = Pick<Prisma.TransactionClient, "$executeRaw" | "$queryRaw" | "streamLease">;
type LeaseDatabase = Readonly<{
  $transaction: <T>(operation: (tx: LeaseTransaction) => Promise<T>) => Promise<T>;
  streamLease: Pick<Prisma.TransactionClient["streamLease"], "deleteMany">;
}>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const safeIdentifier = /^[^\u0000-\u001F\u007F]{1,191}$/u;
const sha256 = /^[0-9a-f]{64}$/;

function validateOwnership(input: LeaseOwnership): void {
  if (!uuid.test(input.connectionId)) throw new Error("Invalid stream connection identifier");
  for (const value of [input.userId, input.sessionId]) {
    if (!safeIdentifier.test(value) || value.trim() !== value) throw new Error("Invalid stream lease owner");
  }
}

function validateTtl(ttlMs: number): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 5_000 || ttlMs > 120_000) {
    throw new Error("Invalid stream lease duration");
  }
}

function positiveLimit(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_000) throw new Error("Invalid stream lease limit");
}

async function databaseNow(tx: LeaseTransaction): Promise<Date> {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS "now"
  `;
  if (!clock?.now || !Number.isFinite(clock.now.getTime())) throw new Error("Database clock is unavailable");
  return clock.now;
}

function runtimeDatabase(database?: LeaseDatabase): LeaseDatabase {
  return database ?? (prisma as unknown as LeaseDatabase);
}

export function hashStreamIpKey(networkIdentity: string, secret = getEnv().AUTH_SECRET): string {
  const normalized = networkIdentity.trim();
  if (normalized.length < 1 || normalized.length > 512 || secret.length < 16) {
    throw new Error("Invalid stream network identity");
  }
  return createHmac("sha256", secret)
    .update("nexion:event-stream-ip:v1\0", "utf8")
    .update(normalized, "utf8")
    .digest("hex");
}

export async function acquireStreamLease(input: AcquireStreamLeaseInput, database?: LeaseDatabase) {
  validateOwnership(input);
  validateTtl(input.ttlMs);
  positiveLimit(input.maxPerUser);
  positiveLimit(input.maxPerIp);
  if (!sha256.test(input.ipKey) || !safeIdentifier.test(input.scope) || input.scope.trim() !== input.scope) {
    throw new Error("Invalid stream lease scope");
  }

  return runtimeDatabase(database).$transaction(async (tx) => {
    const lockKeys = [`stream-ip:${input.ipKey}`, `stream-user:${input.userId}`].sort();
    for (const lockKey of lockKeys) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    }
    const now = await databaseNow(tx);
    await tx.streamLease.deleteMany({ where: { expiresAt: { lte: now } } });
    const [userCount, ipCount] = await Promise.all([
      tx.streamLease.count({ where: { userId: input.userId, expiresAt: { gt: now } } }),
      tx.streamLease.count({ where: { ipKey: input.ipKey, expiresAt: { gt: now } } }),
    ]);
    if (userCount >= input.maxPerUser || ipCount >= input.maxPerIp) {
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Too many active event streams. Close another connection and try again.",
        undefined,
        { "retry-after": String(Math.ceil(input.ttlMs / 1_000)) },
      );
    }
    return tx.streamLease.create({
      data: {
        connectionId: input.connectionId,
        userId: input.userId,
        sessionId: input.sessionId,
        ipKey: input.ipKey,
        scope: input.scope,
        heartbeatAt: now,
        expiresAt: new Date(now.getTime() + input.ttlMs),
      },
    });
  });
}

export async function renewStreamLease(input: RenewStreamLeaseInput, database?: LeaseDatabase): Promise<boolean> {
  validateOwnership(input);
  validateTtl(input.ttlMs);
  return runtimeDatabase(database).$transaction(async (tx) => {
    const now = await databaseNow(tx);
    const result = await tx.streamLease.updateMany({
      where: {
        connectionId: input.connectionId,
        userId: input.userId,
        sessionId: input.sessionId,
        expiresAt: { gt: now },
      },
      data: {
        heartbeatAt: now,
        expiresAt: new Date(now.getTime() + input.ttlMs),
      },
    });
    return result.count === 1;
  });
}

export async function releaseStreamLease(input: LeaseOwnership, database?: LeaseDatabase): Promise<void> {
  validateOwnership(input);
  await runtimeDatabase(database).streamLease.deleteMany({
    where: {
      connectionId: input.connectionId,
      userId: input.userId,
      sessionId: input.sessionId,
    },
  });
}
