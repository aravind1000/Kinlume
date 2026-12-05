import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase("release readiness against PostgreSQL", () => {
  beforeAll(() => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.REGISTRATION_MODE = "closed";
    process.env.RATE_LIMIT_PROVIDER = "database";
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/db/prisma");
    await prisma.$disconnect();
  });

  it("admits the exact deployed release without requiring an open cohort", async () => {
    const [{ checkReadiness }, { RELEASE_SCHEMA_VERSION }] = await Promise.all([
      import("@/lib/health/readiness"),
      import("@/lib/db/migration-manifest"),
    ]);

    await expect(checkReadiness()).resolves.toEqual({
      ready: true,
      releaseVersion: RELEASE_SCHEMA_VERSION,
      checks: {
        database: "up",
        migrations: "current",
        schema: "current",
        catalogs: "current",
        configuration: "valid",
      },
    });
  });
});
