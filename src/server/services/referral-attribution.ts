import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { normalizeEmail } from "@/lib/security/sanitize";

export function referralEmailIdentity(email: string) {
  const normalizedEmail = normalizeEmail(email);
  return { email: normalizedEmail, hash: createHash("sha256").update(normalizedEmail).digest("hex") };
}

export async function lockReferralEmail(tx: Prisma.TransactionClient, emailHash: string) {
  // Signed 64-bit hash keys serialize invite/signup for the same address. A
  // collision merely serializes unrelated addresses; it cannot mix attribution.
  const key = BigInt.asIntN(64, BigInt(`0x${emailHash.slice(0, 16)}`));
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key})`;
}
