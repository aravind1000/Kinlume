import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db/prisma";
import { acquireWorkerLease, createWorkerHolderId } from "@/server/services/worker-lease";
import { runModerationExpiryWorker } from "@/server/workers/moderation-expiry-worker";

const databaseUrl = process.env.DATABASE_URL;
const guarded = (() => {
  if (!databaseUrl) return false;
  const parsed = new URL(databaseUrl);
  return parsed.pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
})();

describe.skipIf(!guarded)("fenced moderation expiry worker", () => {
  const prefix = `moderation-expiry-${randomUUID()}`;
  let sequence = 0;
  const id = (kind: string) => `${prefix}-${kind}-${++sequence}`;

  async function createMember(status: "SUSPENDED" | "BANNED" = "SUSPENDED") {
    return prisma.user.create({ data: { id: id("user"), email: `${sequence}.${prefix}@example.test`, referralCode: id("referral"), status } });
  }

  async function createDueSuspension(userId: string) {
    return prisma.moderationAction.create({
      data: {
        id: id("due"), targetUserId: userId, type: "SUSPEND", reason: "Guarded expiry fixture",
        memberReason: "Temporary test suspension", createdAt: new Date(Date.now() - 48 * 60 * 60_000),
        expiresAt: new Date(Date.now() - 60_000), appealWindowEndsAt: new Date(Date.now() + 60 * 60_000),
      },
    });
  }

  afterEach(async () => {
    const actions = await prisma.moderationAction.findMany({ where: { OR: [{ id: { startsWith: prefix } }, { targetUserId: { startsWith: prefix } }, { reversesActionId: { startsWith: prefix } }] }, select: { id: true } });
    const actionIds = actions.map(({ id: actionId }) => actionId);
    await prisma.emailDispatchItem.deleteMany({ where: { emailJob: { sourceId: { in: actionIds } } } });
    await prisma.emailJob.deleteMany({ where: { sourceId: { in: actionIds } } });
    await prisma.engagementEvent.deleteMany({ where: { sourceId: { in: actionIds } } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: { in: actionIds } }, { targetUserId: { startsWith: prefix } }] } });
    await prisma.moderationAppealToken.deleteMany({ where: { actionId: { in: actionIds } } });
    await prisma.moderationAppeal.deleteMany({ where: { actionId: { in: actionIds } } });
    await prisma.moderationAction.deleteMany({ where: { reversesActionId: { in: actionIds } } });
    await prisma.moderationAction.deleteMany({ where: { id: { in: actionIds } } });
    await prisma.user.deleteMany({ where: { id: { startsWith: prefix } } });
    await prisma.workerRun.deleteMany({ where: { name: "moderation-expiry" } });
    await prisma.workerLease.deleteMany({ where: { name: "moderation-expiry" } });
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("creates one exact restore, recomputes status, and moots the appeal exactly once", async () => {
    const user = await createMember();
    const due = await createDueSuspension(user.id);
    await prisma.moderationAppeal.create({ data: { id: id("appeal"), actionId: due.id, appellantId: user.id, memberReason: "Please review this test suspension.", safeReceipt: id("receipt") } });

    const first = await runModerationExpiryWorker({ database: prisma, maxActions: 10 });
    const second = await runModerationExpiryWorker({ database: prisma, maxActions: 10 });

    expect(first).toMatchObject({ state: "SUCCEEDED", restored: 1, appealsMooted: 1, failed: 0 });
    expect(second).toMatchObject({ state: "SUCCEEDED", restored: 0, failed: 0 });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ status: "ACTIVE" });
    expect(await prisma.moderationAction.findUniqueOrThrow({ where: { id: due.id } })).toMatchObject({ effective: false, expiryProcessedAt: expect.any(Date) });
    const reversals = await prisma.moderationAction.findMany({ where: { reversesActionId: due.id } });
    expect(reversals).toHaveLength(1);
    expect(reversals[0]).toMatchObject({ type: "RESTORE_ACCOUNT", idempotencyKey: `moderation-expiry:${due.id}` });
    expect(await prisma.moderationAppeal.findFirstOrThrow({ where: { actionId: due.id } })).toMatchObject({ status: "MOOT" });
  });

  it("expires the due action without relaxing a newer ban", async () => {
    const user = await createMember("BANNED");
    const due = await createDueSuspension(user.id);
    await prisma.moderationAction.create({ data: { id: id("newer-ban"), targetUserId: user.id, type: "BAN", reason: "Newer test ban", createdAt: new Date(Date.now() - 60 * 60_000) } });

    const result = await runModerationExpiryWorker({ database: prisma, maxActions: 10 });

    expect(result).toMatchObject({ state: "SUCCEEDED", restored: 0, superseded: 1 });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ status: "BANNED" });
    expect(await prisma.moderationAction.findUniqueOrThrow({ where: { id: due.id } })).toMatchObject({ effective: false, expiryProcessedAt: expect.any(Date) });
    expect(await prisma.moderationAction.count({ where: { reversesActionId: due.id } })).toBe(0);
  });

  it("rejects a stale holder after lease takeover without duplicating a restore", async () => {
    const user = await createMember();
    const due = await createDueSuspension(user.id);

    const result = await runModerationExpiryWorker({
      database: prisma,
      maxActions: 1,
      hooks: { afterClaim: async (_claim, lease) => {
        await prisma.$executeRaw(Prisma.sql`
          UPDATE "WorkerLease"
          SET "heartbeatAt" = clock_timestamp() - INTERVAL '2 milliseconds',
              "expiresAt" = clock_timestamp() - INTERVAL '1 millisecond'
          WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId}
            AND "fencingToken" = ${lease.fencingToken}
        `);
        await acquireWorkerLease("moderation-expiry", createWorkerHolderId(), 30_000, prisma);
      } },
    });

    expect(result).toMatchObject({ state: "INTERRUPTED", restored: 0, continuationRequired: true });
    expect(await prisma.moderationAction.count({ where: { reversesActionId: due.id } })).toBe(0);
    expect(await prisma.moderationAction.findUniqueOrThrow({ where: { id: due.id } })).toMatchObject({ effective: true, expiryProcessedAt: null });
  });
});
