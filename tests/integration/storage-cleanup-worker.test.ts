import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const target = new URL(testDatabaseUrl);
  if (target.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)) {
    throw new Error("Storage cleanup integration tests require the disposable loopback nexus_test database.");
  }
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("fenced storage object cleanup", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let worker: typeof import("@/server/workers/storage-cleanup-worker");
  let leases: typeof import("@/server/services/worker-lease");
  const suffix = crypto.randomUUID().replaceAll("-", "");
  const objectIds: string[] = [];
  const workerName = "storage-object-cleanup";

  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Storage cleanup tests require the guarded test process tree.");
    process.env.DATABASE_URL = testDatabaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    worker = await import("@/server/workers/storage-cleanup-worker");
    leases = await import("@/server/services/worker-lease");
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.storageObject.deleteMany({ where: { id: { in: objectIds } } });
    await prisma.workerRun.deleteMany({ where: { name: workerName } });
    await prisma.workerLease.deleteMany({ where: { name: workerName } });
    await prisma.$disconnect();
  });

  async function createPending(label: string, attemptCount = 0) {
    const object = await prisma.storageObject.create({ data: {
      purpose: "PROFILE_AVATAR",
      status: "DELETE_PENDING",
      provider: "integration",
      objectKey: `cleanup/${suffix}-${label}.webp`,
      fileName: "profile-image.webp",
      mimeType: "image/webp",
      sanitizerVersion: "integration-v1",
      width: 20,
      height: 20,
      sizeBytes: 3,
      checksum: "b".repeat(64),
      deleteRequestedAt: new Date(),
      nextAttemptAt: new Date(),
      attemptCount,
    } });
    objectIds.push(object.id);
    return object;
  }

  it("claims before provider I/O and deletes only after the exact live fence finalizes", async () => {
    const object = await createPending("success");
    const remove = vi.fn(async () => {
      const claimed = await prisma.storageObject.findUniqueOrThrow({ where: { id: object.id } });
      expect(claimed).toMatchObject({ status: "DELETE_IN_PROGRESS", claimId: expect.any(String), claimFencingToken: expect.any(BigInt) });
    });
    const summary = await worker.runStorageCleanupWorker({ maxObjects: 1, onlyObjectId: object.id, providerFor: () => ({ remove }) });
    expect(summary).toMatchObject({ state: "SUCCEEDED", leaseAcquired: true, claimed: 1, removed: 1, retried: 0, deadLettered: 0 });
    expect(remove).toHaveBeenCalledOnce();
    expect(await prisma.storageObject.findUnique({ where: { id: object.id } })).toBeNull();
  });

  it("dead-letters after the bounded attempt and does not automatically claim the terminal row", async () => {
    const object = await createPending("dead-letter", 7);
    const remove = vi.fn(async () => { throw new Error("provider body with secret bucket/key"); });
    const failed = await worker.runStorageCleanupWorker({ maxObjects: 1, onlyObjectId: object.id, providerFor: () => ({ remove }) });
    expect(failed).toMatchObject({ state: "FAILED", claimed: 1, deadLettered: 1 });
    expect(await prisma.storageObject.findUniqueOrThrow({ where: { id: object.id } })).toMatchObject({
      status: "DELETE_FAILED", attemptCount: 8, nextAttemptAt: null, lastErrorCode: "STORAGE_REMOVE_FAILED", claimId: null,
    });
    remove.mockClear();
    const terminal = await worker.runStorageCleanupWorker({ maxObjects: 1, onlyObjectId: object.id, providerFor: () => ({ remove }) });
    expect(terminal).toMatchObject({ state: "SUCCEEDED", claimed: 0 });
    expect(remove).not.toHaveBeenCalled();
  });

  it("prevents a stale lease from finalizing after takeover", async () => {
    const object = await createPending("takeover");
    const first = await leases.acquireWorkerLease(workerName, leases.createWorkerHolderId(), 25, prisma);
    expect(first).not.toBeNull();
    const claim = await worker.claimNextStorageObjectForCleanup(prisma, first!, object.id);
    expect(claim).not.toBeNull();
    await prisma.$queryRaw`SELECT clock_timestamp() AS "now" FROM (SELECT pg_sleep(0.060)) AS "wait"`;
    const second = await leases.acquireWorkerLease(workerName, leases.createWorkerHolderId(), 5_000, prisma);
    expect(second?.fencingToken).toBe(first!.fencingToken + 1n);
    await expect(worker.finalizeStorageObjectCleanup(prisma, first!, claim!)).resolves.toBe(false);
    expect(await prisma.storageObject.findUnique({ where: { id: object.id } })).not.toBeNull();
    await prisma.storageObject.update({ where: { id: object.id }, data: { claimExpiresAt: new Date(0) } });
    const takeover = await worker.claimNextStorageObjectForCleanup(prisma, second!, object.id);
    expect(takeover?.claimFencingToken).toBe(second!.fencingToken);
    await expect(worker.finalizeStorageObjectCleanup(prisma, second!, takeover!)).resolves.toBe(true);
    await leases.releaseWorkerLease(second!, prisma);
  });
});
