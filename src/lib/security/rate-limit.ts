import { createHash } from "node:crypto";
import { ApiError } from "@/lib/http/errors";
import { getEnv } from "@/lib/config/env";
import { getRequestTrustContext } from "@/lib/http/request-trust";

type Bucket = { count: number; resetAt: number };
type RateLimitOptions = { limit: number; windowMs: number; key: string };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;
let lastSweepAt = 0;
let lastDatabaseSweepAt = 0;

function pruneBuckets(now: number): void {
  if (now - lastSweepAt < 60_000 && buckets.size < MAX_BUCKETS) return;
  lastSweepAt = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

function enforceMemoryRateLimit({ limit, windowMs, key }: RateLimitOptions): void {
  const now = Date.now();
  pruneBuckets(now);
  const current = buckets.get(key);

  // Fail closed under a key-flood instead of allowing attackers to evict active
  // account throttles from the bounded in-process store.
  if (!current && buckets.size >= MAX_BUCKETS) {
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many requests. Please try again shortly.",
      undefined,
      { "retry-after": "60" },
    );
  }

  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }

  if (current.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many requests. Please try again shortly.",
      undefined,
      { "retry-after": String(retryAfter) },
    );
  }

  current.count += 1;
}

async function enforceDatabaseRateLimit({ limit, windowMs, key }: RateLimitOptions): Promise<void> {
  // Persist only a digest, including for user-scoped and IP-scoped buckets.
  const digest = createHash("sha256").update(key).digest("hex");
  let bucket: { count: number; retryAfter: number } | undefined;
  try {
    const { prisma } = await import("@/lib/db/prisma");
    const now = Date.now();
    if (now - lastDatabaseSweepAt > 60_000) {
      lastDatabaseSweepAt = now;
      // Bounded cleanup runs separately from the limiter and cannot reset an
      // active bucket that another instance refreshed while deletion waited.
      await prisma.$executeRaw`
        DELETE FROM "RateLimitBucket"
        WHERE "resetAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
          AND "key" IN (
            SELECT "key" FROM "RateLimitBucket"
            WHERE "resetAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
            ORDER BY "resetAt" LIMIT 5000
          )
      `;
    }
    [bucket] = await prisma.$queryRaw<Array<{ count: number; retryAfter: number }>>`
      INSERT INTO "RateLimitBucket" ("key", "count", "resetAt")
      VALUES (${digest}, 1, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + ${windowMs} * INTERVAL '1 millisecond')
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE
          WHEN "RateLimitBucket"."resetAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN 1
          ELSE LEAST("RateLimitBucket"."count" + 1, ${limit + 1})
        END,
        "resetAt" = CASE
          WHEN "RateLimitBucket"."resetAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
            THEN (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + ${windowMs} * INTERVAL '1 millisecond'
          ELSE "RateLimitBucket"."resetAt"
        END
      RETURNING "count", GREATEST(1, CEIL(EXTRACT(EPOCH FROM ("resetAt" - (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')))))::integer AS "retryAfter"
    `;
    if (!bucket) throw new Error("Missing rate limit result");
  } catch {
    throw new ApiError(503, "PROVIDER_ERROR", "Request throttling is temporarily unavailable. Please try again shortly.", undefined, { "retry-after": "5" });
  }
  if (bucket.count > limit) {
    throw new ApiError(429, "RATE_LIMITED", "Too many requests. Please try again shortly.", undefined, { "retry-after": String(bucket.retryAfter) });
  }
}

export async function enforceRateLimit(options: RateLimitOptions): Promise<void> {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 1_000_000
    || !Number.isSafeInteger(options.windowMs) || options.windowMs < 1 || options.windowMs > 31 * 24 * 60 * 60_000) {
    throw new Error("Invalid rate-limit configuration");
  }
  if (getEnv().RATE_LIMIT_PROVIDER === "database") return enforceDatabaseRateLimit(options);
  enforceMemoryRateLimit(options);
}

export function rateLimitKey(request: Request, scope: string, userId?: string): string {
  return `${scope}:${userId ?? getRequestTrustContext(request).clientIp}`;
}

/** A privacy-preserving secondary key for account- or token-specific throttles. */
export function rateLimitSubjectKey(scope: string, subject: string): string {
  const digest = createHash("sha256").update(subject).digest("hex");
  return `${scope}:subject:${digest}`;
}

export function clearRateLimitsForTests(): void {
  buckets.clear();
  lastSweepAt = 0;
  lastDatabaseSweepAt = 0;
}
