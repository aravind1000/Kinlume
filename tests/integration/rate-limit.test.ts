import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("shared database rate limits", () => {
  const key = `integration-rate-limit:${crypto.randomUUID()}`;
  const digest = createHash("sha256").update(key).digest("hex");
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let enforceRateLimit: typeof import("@/lib/security/rate-limit").enforceRateLimit;

  beforeAll(async () => {
    if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== "/nexus_test") {
      throw new Error("Shared rate-limit integration tests require the disposable nexus_test database");
    }
    vi.stubEnv("DATABASE_URL", testDatabaseUrl);
    vi.stubEnv("RATE_LIMIT_PROVIDER", "database");
    const { resetEnvForTests } = await import("@/lib/config/env");
    resetEnvForTests();
    ({ prisma } = await import("@/lib/db/prisma"));
    ({ enforceRateLimit } = await import("@/lib/security/rate-limit"));
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$executeRaw`DELETE FROM "RateLimitBucket" WHERE "key" = ${digest}`;
      await prisma.$disconnect();
    }
    vi.unstubAllEnvs();
    const { resetEnvForTests } = await import("@/lib/config/env");
    resetEnvForTests();
  });

  it("admits exactly the configured budget under concurrent requests and resumes after expiry", async () => {
    const attempts = await Promise.allSettled(Array.from({ length: 30 }, () => enforceRateLimit({ key, limit: 10, windowMs: 60_000 })));
    expect(attempts.filter(({ status }) => status === "fulfilled")).toHaveLength(10);
    const rejected = attempts.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(20);
    for (const result of rejected) expect(result.reason).toMatchObject({ status: 429, code: "RATE_LIMITED" });

    const [bucket] = await prisma.$queryRaw<Array<{ count: number }>>`SELECT "count" FROM "RateLimitBucket" WHERE "key" = ${digest}`;
    expect(bucket?.count).toBe(11);
    await prisma.$executeRaw`UPDATE "RateLimitBucket" SET "resetAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '1 second' WHERE "key" = ${digest}`;
    await expect(enforceRateLimit({ key, limit: 10, windowMs: 60_000 })).resolves.toBeUndefined();
  }, 30_000);
});
