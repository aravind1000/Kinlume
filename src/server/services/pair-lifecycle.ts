import { Prisma, type ReportReason } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";

export const SAFETY_REPORT_REASONS = ["HARASSMENT", "SCAM", "UNSAFE_BEHAVIOR", "IMPERSONATION"] as const satisfies readonly ReportReason[];
export const DECLINED_REQUEST_COOLDOWN_DAYS = 30;
export const ANONYMOUS_REQUEST_TTL_DAYS = 7;

export function stablePair(firstId: string, secondId: string): readonly [string, string] {
  // User IDs are CUID/ASCII values. Code-unit comparison matches PostgreSQL's
  // LEAST/GREATEST ordering for this restricted alphabet without locale drift.
  return firstId <= secondId ? [firstId, secondId] : [secondId, firstId];
}

export function stablePairKey(firstId: string, secondId: string): string {
  return stablePair(firstId, secondId).join(":");
}

export function pairConnectionWhere(firstId: string, secondId: string): Prisma.ConnectionWhereInput {
  const [userAId, userBId] = stablePair(firstId, secondId);
  return { OR: [{ userAId, userBId }, { userAId: userBId, userBId: userAId }] };
}

export function pairRequestWhere(firstId: string, secondId: string): Prisma.ConnectionRequestWhereInput {
  return { OR: [{ senderId: firstId, receiverId: secondId }, { senderId: secondId, receiverId: firstId }] };
}

export function pairBlockWhere(firstId: string, secondId: string): Prisma.BlockWhereInput {
  return { OR: [{ blockerId: firstId, blockedId: secondId }, { blockerId: secondId, blockedId: firstId }] };
}

export function pairUnsafeReportWhere(firstId: string, secondId: string): Prisma.ReportWhereInput {
  return {
    status: { in: ["OPEN", "REVIEWING"] },
    reason: { in: [...SAFETY_REPORT_REASONS] },
    OR: [
      { reporterId: firstId, reportedUserId: secondId },
      { reporterId: secondId, reportedUserId: firstId },
    ],
  };
}

export async function lockPairUsers(tx: Prisma.TransactionClient, firstId: string, secondId: string): Promise<void> {
  const ids = stablePair(firstId, secondId);
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR NO KEY UPDATE`;
}

export function isRetryablePairTransactionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; meta?: unknown };
  if (candidate.code === "P2034") return true;
  if (candidate.code !== "P2010" || !candidate.meta || typeof candidate.meta !== "object") return false;
  return ["40001", "40P01"].includes(String((candidate.meta as { code?: unknown }).code));
}

export async function serializablePairTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const maximumAttempts = 8;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 20_000 });
    } catch (error) {
      if (!isRetryablePairTransactionError(error) || attempt === maximumAttempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, 25 * 2 ** attempt)));
    }
  }
  throw new Error("Serializable pair transaction retry exhausted");
}
