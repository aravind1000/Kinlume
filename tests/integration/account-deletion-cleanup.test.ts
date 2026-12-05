import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl && new URL(databaseUrl).pathname !== "/nexus_test") {
  throw new Error("Account deletion cleanup integration tests require the disposable nexus_test database.");
}

describe.skipIf(!databaseUrl)("durable account deletion cleanup", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let deleteAccount: typeof import("@/server/services/account-service").deleteAccount;
  let hashPassword: typeof import("@/lib/auth/password").hashPassword;
  const marker = crypto.randomUUID();
  const password = "DeleteCleanup123!";
  const retainedUsers: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    ({ deleteAccount } = await import("@/server/services/account-service"));
    ({ hashPassword } = await import("@/lib/auth/password"));
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.accountDeletionStorageObject.updateMany({
      where: { cleanup: { userId: { in: retainedUsers } }, removedAt: null },
      data: { removedAt: new Date() },
    });
    await prisma.user.deleteMany({ where: { id: { in: retainedUsers } } });
    await prisma.$disconnect();
  });

  async function createMember(label: string) {
    const user = await prisma.user.create({ data: {
      email: `deletion-${label}-${marker}@nexus.test`,
      referralCode: `deletion-${label}-${marker}`,
      passwordHash: await hashPassword(password),
      emailVerifiedAt: new Date(),
      onboardingCompleted: true,
      profile: { create: { firstName: "Deletion", lastName: label } },
      preference: { create: {} },
    } });
    retainedUsers.push(user.id);
    return user;
  }

  it("finalizes only after every idempotent storage removal succeeds", async () => {
    const user = await createMember("success");
    await prisma.storageObject.create({ data: {
      ownerId: user.id,
      provider: "local",
      objectKey: `${user.id}/${crypto.randomUUID()}.png`,
      fileName: "avatar.png",
      mimeType: "image/png",
      sizeBytes: 1,
      purpose: "PROFILE_AVATAR",
      status: "DELETE_PENDING",
      checksum: "0".repeat(64),
    } });

    await deleteAccount(user.id, password);

    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect(await prisma.accountDeletionCleanup.findUnique({ where: { userId: user.id } })).toBeNull();
  });

  it("keeps a sealed retry inventory and inaccessible DELETED user when storage is unavailable", async () => {
    const user = await createMember("retry");
    await prisma.storageObject.create({ data: {
      ownerId: user.id,
      provider: "unavailable",
      objectKey: `${user.id}/${crypto.randomUUID()}.png`,
      fileName: "private-avatar.png",
      mimeType: "image/png",
      sizeBytes: 1,
      purpose: "PROFILE_AVATAR",
      status: "DELETE_PENDING",
      checksum: "0".repeat(64),
    } });

    await deleteAccount(user.id, password);

    const retained = await prisma.user.findUnique({ where: { id: user.id } });
    expect(retained).toMatchObject({ status: "DELETED", passwordHash: null, discoverable: false, discoveryMode: "OPTED_OUT" });
    expect(retained?.email).toMatch(/^deleted\+[0-9a-f-]+@deleted\.invalid$/);
    const cleanup = await prisma.accountDeletionCleanup.findUnique({
      where: { userId: user.id },
      include: { storageObjects: true },
    });
    expect(cleanup).toMatchObject({ inventorySealedAt: expect.any(Date), lastErrorCode: "STORAGE_REMOVE_FAILED" });
    expect(cleanup?.storageObjects).toHaveLength(1);
    expect(cleanup?.storageObjects[0]).toMatchObject({ removedAt: null, lastErrorCode: "STORAGE_REMOVE_FAILED", attemptCount: 1 });
    await expect(prisma.user.delete({ where: { id: user.id } })).rejects.toThrow(/blocked until storage cleanup succeeds/i);
    await expect(prisma.accountDeletionStorageObject.create({ data: {
      cleanupId: cleanup!.id,
      storageObjectId: `late-${marker}`,
      provider: "local",
      objectKey: `${user.id}/${crypto.randomUUID()}.png`,
    } })).rejects.toThrow(/inventory is sealed/i);
    await expect(prisma.accountDeletionCleanup.delete({ where: { id: cleanup!.id } })).rejects.toThrow(/cannot be removed before its user/i);
  });
});
