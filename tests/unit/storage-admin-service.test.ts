const database = vi.hoisted(() => ({
  transaction: vi.fn(),
  list: vi.fn(),
  queryRaw: vi.fn(),
  update: vi.fn(),
  auditCreate: vi.fn(),
  elevationCheck: vi.fn(),
}));

const transactionClient = {
  $queryRaw: database.queryRaw,
  storageObject: { update: database.update },
  auditLog: { create: database.auditCreate },
};

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: database.transaction,
    storageObject: { findMany: database.list },
  },
}));

vi.mock("@/server/services/admin-elevation-service", () => ({
  lockAndRequireAdminElevation: database.elevationCheck,
}));

import { listStorageDeadLetters, retryFailedStorageObject } from "@/server/services/storage-operations-service";

const now = new Date("2026-09-30T08:30:00.000Z");
const credential = {
  tokenHash: "a".repeat(64),
  sessionId: "session-admin-1",
  userId: "admin-1",
  role: "ADMIN" as const,
  requiredScope: "DEAD_LETTER_RETRY" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  database.elevationCheck.mockResolvedValue(undefined);
  database.transaction.mockImplementation(async (operation: (tx: typeof transactionClient) => unknown) => operation(transactionClient));
});

describe("storage cleanup administration", () => {
  it("lists a bounded privacy-minimized dead-letter projection", async () => {
    database.list.mockResolvedValue([{
      id: "object-1",
      purpose: "MESSAGE_IMAGE",
      attemptCount: 8,
      lastErrorCode: "STORAGE_REMOVE_FAILED",
      updatedAt: now,
      provider: "must-not-leak",
      objectKey: "must-not-leak",
      checksum: "must-not-leak",
      ownerId: "must-not-leak",
    }]);

    const result = await listStorageDeadLetters(1);

    expect(result).toEqual([{
      id: "object-1",
      purpose: "MESSAGE_IMAGE",
      attemptCount: 8,
      lastErrorCode: "STORAGE_REMOVE_FAILED",
      updatedAt: now,
    }]);
    expect(database.list).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: "DELETE_FAILED" },
      take: 1,
    }));
    expect(JSON.stringify(result)).not.toContain("must-not-leak");
  });

  it("requires a locked elevation, resets the exact dead letter, and writes a redacted audit record", async () => {
    database.queryRaw.mockResolvedValue([{
      id: "object-1",
      purpose: "PROFILE_AVATAR",
      status: "DELETE_FAILED",
      attemptCount: 8,
      deleteRequestedAt: new Date("2026-09-29T08:30:00.000Z"),
      databaseNow: now,
    }]);
    database.update.mockResolvedValue({
      id: "object-1",
      purpose: "PROFILE_AVATAR",
      attemptCount: 0,
      lastErrorCode: null,
      updatedAt: now,
    });
    database.auditCreate.mockResolvedValue({ id: "audit-1" });

    const result = await retryFailedStorageObject(credential, "object-1");

    expect(database.elevationCheck).toHaveBeenCalledWith(transactionClient, credential);
    expect(database.update).toHaveBeenCalledWith({
      where: { id: "object-1" },
      data: {
        status: "DELETE_PENDING",
        attemptCount: 0,
        nextAttemptAt: now,
        deleteRequestedAt: new Date("2026-09-29T08:30:00.000Z"),
        expiresAt: null,
        claimId: null,
        claimFencingToken: null,
        claimExpiresAt: null,
        lastErrorCode: null,
      },
      select: {
        id: true,
        purpose: true,
        attemptCount: true,
        lastErrorCode: true,
        updatedAt: true,
      },
    });
    expect(database.auditCreate).toHaveBeenCalledWith({ data: {
      actorId: "admin-1",
      action: "ADMIN_RETRY_STORAGE_CLEANUP",
      entityType: "StorageObject",
      entityId: "object-1",
      metadata: { purpose: "PROFILE_AVATAR", previousAttemptCount: 8 },
    } });
    expect(JSON.stringify(database.auditCreate.mock.calls[0])).not.toContain("objectKey");
    expect(result).toEqual({
      id: "object-1",
      purpose: "PROFILE_AVATAR",
      attemptCount: 0,
      lastErrorCode: null,
      updatedAt: now,
    });
  });

  it("does not retry an object outside the terminal dead-letter state", async () => {
    database.queryRaw.mockResolvedValue([{
      id: "object-1",
      purpose: "MESSAGE_IMAGE",
      status: "DELETE_PENDING",
      attemptCount: 2,
      deleteRequestedAt: now,
      databaseNow: now,
    }]);

    await expect(retryFailedStorageObject(credential, "object-1")).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(database.update).not.toHaveBeenCalled();
    expect(database.auditCreate).not.toHaveBeenCalled();
  });

  it("returns an indistinguishable not-found error for a missing object", async () => {
    database.queryRaw.mockResolvedValue([]);

    await expect(retryFailedStorageObject(credential, "missing")).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });
});
