import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  list: vi.fn(), anonymous: vi.fn(), restrictions: vi.fn(),
  find: vi.fn(), remove: vi.fn(), audit: vi.fn(), lock: vi.fn(), transaction: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  block: { findMany: mocks.list }, user: { findMany: mocks.anonymous },
  contentRestriction: { findMany: mocks.restrictions }, $transaction: mocks.transaction,
} }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => ({ AUTH_SECRET: "test-blocked-account-cursor-secret-32-characters" }) }));

import { listBlockedAccounts, unblockAccountById, unblockAccountByUserId } from "@/server/services/blocked-account-service";

function record(id = "block-c", peerId = "private-peer-id") {
  return {
    id, createdAt: new Date("2026-10-01T10:00:00.000Z"),
    blocked: {
      id: peerId, status: "ACTIVE", emailVerifiedAt: new Date("2026-09-01"),
      onboardingCompleted: true, discoverable: true, discoveryMode: "VISIBLE",
      profile: { id: `profile-${peerId}`, firstName: "Public", lastName: "Member" } as { id: string; firstName: string; lastName: string } | null,
      preference: { defaultProfileVisibility: "PUBLIC" } as { defaultProfileVisibility: string } | null,
      profilePrivacy: [] as { visibility: string }[], initiatedBlocks: [] as { id: string }[],
    },
  };
}

const tx = {
  block: { findFirst: mocks.find, deleteMany: mocks.remove },
  auditLog: { create: mocks.audit }, $queryRaw: mocks.lock,
} as unknown as Prisma.TransactionClient;

describe("blocked account listing privacy and pagination", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    mocks.list.mockResolvedValue([record()]);
    mocks.anonymous.mockResolvedValue([]);
    mocks.restrictions.mockResolvedValue([]);
  });
  afterEach(() => { vi.useRealTimers(); });

  it("returns only block ID, public name, and date with an outgoing-only bounded query", async () => {
    const result = await listBlockedAccounts("viewer");
    expect(result).toEqual({ blocks: [{ id: "block-c", displayName: "Public Member", createdAt: "2026-10-01T10:00:00.000Z" }], nextCursor: null });
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({
      where: { blockerId: "viewer", createdAt: { lte: new Date() } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 21,
    }));
    const projection = mocks.list.mock.calls[0]![0].select;
    expect(projection).not.toHaveProperty("reason");
    expect(projection.blocked.select).not.toHaveProperty("email");
    expect(projection.blocked.select.profile.select).not.toHaveProperty("avatarUrl");
    expect(JSON.stringify(result)).not.toContain("private-peer-id");
  });

  it.each([
    ["private name", (item: ReturnType<typeof record>) => { item.blocked.profilePrivacy = [{ visibility: "PRIVATE" }]; }],
    ["connection-only name after relationship ends", (item: ReturnType<typeof record>) => { item.blocked.profilePrivacy = [{ visibility: "CONNECTIONS_ONLY" }]; }],
    ["matching-only name", (item: ReturnType<typeof record>) => { item.blocked.profilePrivacy = [{ visibility: "MATCHING_ONLY" }]; }],
    ["private profile even with public name override", (item: ReturnType<typeof record>) => { item.blocked.preference = { defaultProfileVisibility: "PRIVATE" }; item.blocked.profilePrivacy = [{ visibility: "PUBLIC" }]; }],
    ["private default", (item: ReturnType<typeof record>) => { item.blocked.preference = { defaultProfileVisibility: "MATCHING_ONLY" }; }],
    ["missing preference even with public name override", (item: ReturnType<typeof record>) => { item.blocked.preference = null; item.blocked.profilePrivacy = [{ visibility: "PUBLIC" }]; }],
    ["inactive account", (item: ReturnType<typeof record>) => { item.blocked.status = "SUSPENDED"; }],
    ["deleted account", (item: ReturnType<typeof record>) => { item.blocked.status = "DELETED"; }],
    ["incomplete onboarding", (item: ReturnType<typeof record>) => { item.blocked.onboardingCompleted = false; }],
    ["hidden account", (item: ReturnType<typeof record>) => { item.blocked.discoveryMode = "HIDDEN"; }],
    ["undiscoverable account", (item: ReturnType<typeof record>) => { item.blocked.discoverable = false; }],
    ["reverse block", (item: ReturnType<typeof record>) => { item.blocked.initiatedBlocks = [{ id: "reverse" }]; }],
    ["missing profile", (item: ReturnType<typeof record>) => { item.blocked.profile = null; }],
  ])("uses a generic label for %s", async (_name, change) => {
    const item = record(); change(item); mocks.list.mockResolvedValue([item]);
    const result = await listBlockedAccounts("viewer");
    expect(result.blocks[0]).toEqual({ id: item.id, displayName: "Blocked account", createdAt: item.createdAt.toISOString() });
    expect(JSON.stringify(result)).not.toMatch(/Public|Member|private-peer-id/);
  });

  it("redacts every unrevealed introduction and legacy anonymous conversation regardless of status", async () => {
    mocks.anonymous.mockResolvedValue([{ id: "private-peer-id" }]);
    const result = await listBlockedAccounts("viewer");
    expect(result.blocks[0]?.displayName).toBe("Blocked account");
    const query = mocks.anonymous.mock.calls[0]![0];
    expect(query.where.id).toEqual({ in: ["private-peer-id"] });
    expect(query.select).toEqual({ id: true });
    expect(query.where.OR).toEqual([
      { anonymousIntroductionsInitiated: { some: { recipientId: "viewer", OR: [{ conversationId: null }, { conversation: { identityRevealedAt: null } }] } } },
      { anonymousIntroductionsReceived: { some: { initiatorId: "viewer", OR: [{ conversationId: null }, { conversation: { identityRevealedAt: null } }] } } },
      { conversationParticipants: { some: { conversation: { kind: "ANONYMOUS", identityRevealedAt: null, participants: { some: { userId: "viewer" } } } } } },
    ]);
  });

  it.each([
    ["USER", "private-peer-id"], ["PROFILE", "profile-private-peer-id"],
  ])("redacts moderated %s identity while preserving the ability to unblock", async (subjectType, subjectId) => {
    mocks.restrictions.mockResolvedValue([{ subjectType, subjectId }]);
    expect((await listBlockedAccounts("viewer")).blocks[0]).toMatchObject({ id: "block-c", displayName: "Blocked account" });
    expect(mocks.restrictions).toHaveBeenCalledWith(expect.objectContaining({ where: {
      active: true, OR: [
        { subjectType: "USER", subjectId: { in: ["private-peer-id"] } },
        { subjectType: "PROFILE", subjectId: { in: ["profile-private-peer-id"] } },
      ],
    } }));
  });

  it("returns empty state without extra identity lookups", async () => {
    mocks.list.mockResolvedValue([]);
    expect(await listBlockedAccounts("viewer")).toEqual({ blocks: [], nextCursor: null });
    expect(mocks.anonymous).not.toHaveBeenCalled();
    expect(mocks.restrictions).not.toHaveBeenCalled();
  });

  it("uses a stable keyset even when the prior page anchor has been deleted", async () => {
    mocks.list.mockResolvedValueOnce([record("block-c"), record("block-b")]);
    const first = await listBlockedAccounts("viewer", { limit: 1 });
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.blocks.map(({ id }) => id)).toEqual(["block-c"]);
    mocks.list.mockResolvedValueOnce([record("block-b")]);
    const second = await listBlockedAccounts("viewer", { limit: 1, cursor: first.nextCursor! });
    expect(second.blocks.map(({ id }) => id)).toEqual(["block-b"]);
    expect(second.nextCursor).toBeNull();
    expect(mocks.list.mock.calls[1]![0]).toMatchObject({
      where: { blockerId: "viewer", OR: [
        { createdAt: { lt: record().createdAt } }, { createdAt: record().createdAt, id: { lt: "block-c" } },
      ] }, take: 2,
    });
    expect(mocks.list.mock.calls[1]![0]).not.toHaveProperty("cursor");
  });

  it("rejects a cursor from another account, tampered cursor, or expired cursor before database access", async () => {
    mocks.list.mockResolvedValueOnce([record("block-c"), record("block-b")]);
    const { nextCursor } = await listBlockedAccounts("viewer", { limit: 1 });
    mocks.list.mockClear();
    await expect(listBlockedAccounts("other-member", { cursor: nextCursor! })).rejects.toMatchObject({ status: 400 });
    const tampered = `${nextCursor![0] === "A" ? "B" : "A"}${nextCursor!.slice(1)}`;
    await expect(listBlockedAccounts("viewer", { cursor: tampered })).rejects.toMatchObject({ status: 400 });
    vi.setSystemTime(new Date("2026-10-04"));
    await expect(listBlockedAccounts("viewer", { cursor: nextCursor! })).rejects.toMatchObject({ status: 400 });
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it.each([{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { cursor: "x".repeat(1_025) }])("rejects unbounded input %j", async (input) => {
    await expect(listBlockedAccounts("viewer", input)).rejects.toMatchObject({ status: 400 });
    expect(mocks.list).not.toHaveBeenCalled();
  });
});

describe("ownership-safe serialized unblock", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.transaction.mockImplementation(async (operation: (database: Prisma.TransactionClient) => Promise<unknown>) => operation(tx));
    mocks.find.mockResolvedValue({ id: "own-block", blockedId: "peer" });
    mocks.remove.mockResolvedValue({ count: 1 });
    mocks.audit.mockResolvedValue({});
    mocks.lock.mockResolvedValue([]);
  });

  it("deletes only the owned outgoing edge and audits after the shared pair lock", async () => {
    expect(await unblockAccountById("viewer", "own-block")).toEqual({ unblocked: true, blockId: "own-block" });
    expect(mocks.find.mock.calls.map(([query]) => query.where)).toEqual([
      { blockerId: "viewer", id: "own-block" }, { blockerId: "viewer", id: "own-block" },
    ]);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({ where: { id: "own-block", blockerId: "viewer", blockedId: "peer" } });
    expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({ data: {
      actorId: "viewer", targetUserId: "peer", action: "USER_UNBLOCKED", entityType: "Block", entityId: "own-block",
    } });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable", timeout: 20_000 });
    const sql = mocks.lock.mock.calls[0]![0];
    expect(sql.join(" ")).toContain('ORDER BY "id" FOR NO KEY UPDATE');
    expect(mocks.find.mock.invocationCallOrder[0]).toBeLessThan(mocks.lock.mock.invocationCallOrder[0]!);
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(mocks.find.mock.invocationCallOrder[1]!);
    expect(mocks.remove.mock.invocationCallOrder[0]).toBeLessThan(mocks.audit.mock.invocationCallOrder[0]!);
  });

  it("does not delete or audit a missing or foreign block ID", async () => {
    mocks.find.mockResolvedValue(null);
    await expect(unblockAccountById("viewer", "foreign-block")).rejects.toMatchObject({ status: 404 });
    expect(mocks.find).toHaveBeenCalledWith({ where: { blockerId: "viewer", id: "foreign-block" }, select: { blockedId: true } });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.lock).not.toHaveBeenCalled();
  });

  it("rechecks the original block after waiting for a concurrent pair mutation", async () => {
    let release!: () => void;
    mocks.lock.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    mocks.find.mockResolvedValueOnce({ blockedId: "peer" }).mockResolvedValueOnce(null);
    const operation = unblockAccountById("viewer", "old-block");
    await vi.waitFor(() => expect(mocks.lock).toHaveBeenCalledOnce());
    expect(mocks.find).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
    release();
    await expect(operation).rejects.toMatchObject({ status: 404 });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("never reports success or creates an audit if the exact deletion did not occur", async () => {
    mocks.remove.mockResolvedValue({ count: 0 });
    await expect(unblockAccountById("viewer", "own-block")).rejects.toMatchObject({ status: 404 });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("retries a serialization conflict using the existing pair transaction policy", async () => {
    mocks.transaction.mockRejectedValueOnce({ code: "P2034" });
    expect(await unblockAccountById("viewer", "own-block")).toEqual({ unblocked: true, blockId: "own-block" });
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledOnce();
  });

  it("retains the legacy result and takes the same lock even if the outgoing edge is absent", async () => {
    mocks.find.mockResolvedValue(null);
    expect(await unblockAccountByUserId("viewer", "peer")).toEqual({ unblocked: true });
    expect(mocks.lock).toHaveBeenCalledOnce();
    expect(mocks.find).toHaveBeenCalledWith({ where: { blockerId: "viewer", blockedId: "peer" }, select: { id: true } });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("propagates audit failures so the transaction cannot commit a deletion without its audit", async () => {
    mocks.audit.mockRejectedValue(new Error("audit write failed"));
    await expect(unblockAccountById("viewer", "own-block")).rejects.toThrow("audit write failed");
    expect(mocks.transaction).toHaveBeenCalledOnce();
  });
});
