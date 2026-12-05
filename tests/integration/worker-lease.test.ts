import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  acquireWorkerLease,
  isWorkerLeaseCurrent,
  releaseWorkerLease,
  renewWorkerLease,
} from "@/server/services/worker-lease";

const databaseUrl = process.env.DATABASE_URL;
const guarded = (() => {
  if (!databaseUrl) return false;
  const parsed = new URL(databaseUrl);
  return parsed.pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
})();

describe.skipIf(!guarded)("PostgreSQL worker lease fencing", () => {
  const prefix = `lease-test-${randomUUID()}`;
  const name = (suffix: string) => `${prefix}:${suffix}`;

  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") {
      throw new Error("Worker lease integration tests require the guarded test process tree.");
    }
    await prisma.workerLease.deleteMany({ where: { name: { startsWith: prefix } } });
  });

  afterAll(async () => {
    await prisma.workerLease.deleteMany({ where: { name: { startsWith: prefix } } });
    await prisma.$disconnect();
  });

  it("allows exactly one simultaneous acquirer without incrementing for the rejected contender", async () => {
    const leaseName = name("concurrent");
    const holders = [randomUUID(), randomUUID()];
    const attempts = await Promise.all(holders.map((holder) => acquireWorkerLease(leaseName, holder, 5_000)));
    const acquired = attempts.filter((value) => value !== null);
    expect(acquired).toHaveLength(1);
    expect(acquired[0]?.fencingToken).toBe(1n);
    expect(await acquireWorkerLease(leaseName, randomUUID(), 5_000)).toBeNull();
    const stored = await prisma.workerLease.findUniqueOrThrow({ where: { name: leaseName } });
    expect(stored.fencingToken).toBe(1n);
  });

  it("uses database expiry, refuses expired renewal, and fences the stale holder after takeover", async () => {
    const leaseName = name("takeover");
    const first = await acquireWorkerLease(leaseName, randomUUID(), 25);
    expect(first).not.toBeNull();
    await prisma.$queryRaw(Prisma.sql`
      SELECT clock_timestamp() AS "now"
      FROM (SELECT pg_sleep(0.060)) AS "wait"
    `);

    expect(await renewWorkerLease(first!, 5_000)).toBeNull();
    const second = await acquireWorkerLease(leaseName, randomUUID(), 5_000);
    expect(second?.fencingToken).toBe(first!.fencingToken + 1n);
    expect(await isWorkerLeaseCurrent(first!)).toBe(false);
    expect(await releaseWorkerLease(first!)).toBe(false);
    expect(await isWorkerLeaseCurrent(second!)).toBe(true);
  });

  it("preserves the token on exact release and rejects a reused holder carrying a stale token", async () => {
    const leaseName = name("reuse");
    const holderId = randomUUID();
    const first = await acquireWorkerLease(leaseName, holderId, 5_000);
    expect(first).not.toBeNull();
    expect(await releaseWorkerLease(first!)).toBe(true);
    const released = await prisma.workerLease.findUniqueOrThrow({ where: { name: leaseName } });
    expect(released.fencingToken).toBe(first!.fencingToken);
    expect(released.holderId).toBeNull();

    const second = await acquireWorkerLease(leaseName, holderId, 5_000);
    expect(second?.fencingToken).toBe(first!.fencingToken + 1n);
    expect(await renewWorkerLease(first!, 5_000)).toBeNull();
    expect(await releaseWorkerLease(first!)).toBe(false);
    expect(await releaseWorkerLease(second!)).toBe(true);
  });

  it("renews only a current exact lease and extends from the PostgreSQL clock", async () => {
    const current = await acquireWorkerLease(name("renew"), randomUUID(), 1_000);
    expect(current).not.toBeNull();
    const renewed = await renewWorkerLease(current!, 5_000);
    expect(renewed?.fencingToken).toBe(current!.fencingToken);
    expect(renewed!.heartbeatAt.getTime()).toBeGreaterThanOrEqual(current!.heartbeatAt.getTime());
    expect(renewed!.expiresAt.getTime()).toBeGreaterThan(current!.expiresAt.getTime());
  });
});
