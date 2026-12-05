import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  let transactionDepth = 0;
  const tx = {
    $queryRaw: vi.fn(),
    user: { updateMany: vi.fn(), delete: vi.fn() },
    profile: { updateMany: vi.fn() },
    session: { deleteMany: vi.fn() },
    userPasskey: { deleteMany: vi.fn() },
    passkeyChallenge: { deleteMany: vi.fn() },
    verificationToken: { deleteMany: vi.fn() },
    subscription: { findMany: vi.fn() },
    billingCheckoutAttempt: { findMany: vi.fn(), updateMany: vi.fn() },
    auditLog: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    storageObject: { findMany: vi.fn(), updateMany: vi.fn() },
    messageAttachment: { updateMany: vi.fn() },
    postImage: { deleteMany: vi.fn() },
    accountDeletionCleanup: { create: vi.fn(), update: vi.fn() },
    conversation: { deleteMany: vi.fn(), updateMany: vi.fn() },
    aIRequest: { deleteMany: vi.fn() },
    emailDelivery: { deleteMany: vi.fn() },
    analyticsEvent: { deleteMany: vi.fn() },
    circlePostReaction: { deleteMany: vi.fn() },
    circleCommentReaction: { deleteMany: vi.fn() },
    circlePostSave: { deleteMany: vi.fn() },
    postReaction: { deleteMany: vi.fn() },
    postCommentReaction: { deleteMany: vi.fn() },
    postSave: { deleteMany: vi.fn() },
    notification: { deleteMany: vi.fn() },
    project: { deleteMany: vi.fn() },
    engagementEvent: { deleteMany: vi.fn() },
    emailDispatchItem: { findMany: vi.fn() },
    emailDispatch: { updateMany: vi.fn() },
    emailJob: { updateMany: vi.fn() },
  };
  return {
    tx,
    findUser: vi.fn(),
    preflightAttempts: vi.fn(),
    preflightAudit: vi.fn(),
    payment: { name: "stripe-compatible", getCheckout: vi.fn(), expireCheckout: vi.fn() },
    cleanupWorker: vi.fn(),
    transactionDepth: () => transactionDepth,
    transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => {
      transactionDepth += 1;
      try { return await callback(tx); }
      finally { transactionDepth -= 1; }
    }),
  };
});

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
    billingCheckoutAttempt: { findMany: mocks.preflightAttempts },
    auditLog: { findUnique: mocks.preflightAudit },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/auth/password", () => ({
  hashPassword: vi.fn(),
  verifyPassword: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/server/providers/payment", () => ({ getPaymentProvider: () => mocks.payment }));
vi.mock("@/server/workers/account-deletion-worker", () => ({
  runAccountDeletionCleanupWorker: mocks.cleanupWorker,
}));

import { deleteAccount } from "@/server/services/account-service";

describe("account deletion durable cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUser.mockResolvedValue({ id: "member-1", passwordHash: "hash", status: "ACTIVE" });
    mocks.preflightAttempts.mockResolvedValue([]);
    mocks.preflightAudit.mockResolvedValue(null);
    mocks.tx.$queryRaw.mockResolvedValue([{ id: "member-1" }]);
    mocks.tx.user.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.subscription.findMany.mockResolvedValue([]);
    mocks.tx.billingCheckoutAttempt.findMany.mockResolvedValue([]);
    mocks.tx.auditLog.findUnique.mockResolvedValue(null);
    mocks.tx.storageObject.findMany.mockResolvedValue([
      { id: "upload-1", provider: "s3", objectKey: "member-1/avatar.png" },
    ]);
    mocks.tx.accountDeletionCleanup.create.mockResolvedValue({ id: "cleanup-1" });
    mocks.tx.emailDispatchItem.findMany.mockResolvedValue([
      { dispatchId: "dispatch-requested" },
      { dispatchId: "dispatch-requested" },
    ]);
    mocks.cleanupWorker.mockResolvedValue({ state: "SUCCEEDED", finalized: 1 });
  });

  it("commits an inaccessible account and a sealed cleanup inventory before best-effort cleanup", async () => {
    await deleteAccount("member-1", "CorrectPassword123!");

    expect(mocks.tx.userPasskey.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.passkeyChallenge.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });

    expect(mocks.tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "member-1", passwordHash: "hash", status: "ACTIVE" },
      data: expect.objectContaining({ status: "DELETED", passwordHash: null, discoverable: false, discoveryMode: "OPTED_OUT" }),
    }));
    expect(mocks.tx.accountDeletionCleanup.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "member-1",
        storageObjects: { create: [{ storageObjectId: "upload-1", provider: "s3", objectKey: "member-1/avatar.png" }] },
      }),
      select: { id: true },
    });
    expect(mocks.tx.accountDeletionCleanup.update).toHaveBeenCalledWith({
      where: { id: "cleanup-1" },
      data: { inventorySealedAt: expect.any(Date) },
    });
    expect(mocks.tx.session.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.verificationToken.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.profile.updateMany).toHaveBeenCalledWith({
      where: { userId: "member-1" },
      data: { avatarStorageObjectId: null, avatarUrl: null },
    });
    expect(mocks.tx.messageAttachment.updateMany).toHaveBeenCalledWith({
      where: { storageObject: { ownerId: "member-1" } },
      data: { storageObjectId: null },
    });
    expect(mocks.tx.postImage.deleteMany).toHaveBeenCalledWith({ where: { storageObject: { ownerId: "member-1" } } });
    expect(mocks.tx.postImage.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(mocks.tx.storageObject.updateMany.mock.invocationCallOrder[0]!);
    expect(mocks.tx.storageObject.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ownerId: "member-1" },
      data: expect.objectContaining({ status: "DELETE_PENDING", claimId: null }),
    }));
    expect(mocks.tx.engagementEvent.deleteMany).toHaveBeenCalledWith({ where: { recipientId: "member-1" } });
    expect(mocks.tx.circlePostReaction.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.circleCommentReaction.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.circlePostSave.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.postReaction.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.postCommentReaction.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.postSave.deleteMany).toHaveBeenCalledWith({ where: { userId: "member-1" } });
    expect(mocks.tx.user.delete).not.toHaveBeenCalled();
    expect(mocks.cleanupWorker).toHaveBeenCalledWith(expect.objectContaining({ onlyUserId: "member-1", maxJobs: 1 }));
    expect(mocks.cleanupWorker.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.transaction.mock.invocationCallOrder[0]!);
  });

  it("performs checkout lookup and expiration outside the transaction then revalidates exact state", async () => {
    const checkout = { id: "checkout-attempt", revision: 3n, provider: "stripe-compatible", providerCheckoutId: "cs_open", status: "OPEN" };
    mocks.preflightAttempts.mockResolvedValue([checkout]);
    mocks.tx.billingCheckoutAttempt.findMany.mockResolvedValue([checkout]);
    mocks.payment.getCheckout.mockImplementation(async () => {
      expect(mocks.transactionDepth()).toBe(0);
      return { id: "cs_open", status: "open", expiresAt: 2_000_000_000 };
    });
    mocks.payment.expireCheckout.mockImplementation(async () => {
      expect(mocks.transactionDepth()).toBe(0);
    });
    mocks.tx.billingCheckoutAttempt.updateMany.mockResolvedValue({ count: 1 });

    await deleteAccount("member-1", "CorrectPassword123!");

    expect(mocks.payment.getCheckout).toHaveBeenCalledWith("cs_open");
    expect(mocks.payment.expireCheckout).toHaveBeenCalledWith("cs_open");
    expect(mocks.tx.billingCheckoutAttempt.updateMany).toHaveBeenCalledWith({
      where: { id: "checkout-attempt", revision: 3n, status: "OPEN", providerCheckoutId: "cs_open" },
      data: expect.objectContaining({ status: "EXPIRED", revision: { increment: 1 }, claimId: null }),
    });
  });

  it("does not make a committed deletion accessible again when immediate storage cleanup fails", async () => {
    mocks.cleanupWorker.mockRejectedValueOnce(new Error("provider secret should not escape"));

    await expect(deleteAccount("member-1", "CorrectPassword123!")).resolves.toBeUndefined();

    expect(mocks.tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "DELETED" }) }));
    expect(mocks.tx.accountDeletionCleanup.create).toHaveBeenCalledTimes(1);
  });

  it("allows an exact terminal FAILED attempt with no provider session to expire in the deletion commit", async () => {
    const checkout = { id: "checkout-failed", revision: 8n, provider: "stripe-compatible", providerCheckoutId: null, status: "FAILED" };
    mocks.preflightAttempts.mockResolvedValue([checkout]);
    mocks.tx.billingCheckoutAttempt.findMany.mockResolvedValue([checkout]);
    mocks.tx.billingCheckoutAttempt.updateMany.mockResolvedValue({ count: 1 });

    await deleteAccount("member-1", "CorrectPassword123!");

    expect(mocks.payment.getCheckout).not.toHaveBeenCalled();
    expect(mocks.payment.expireCheckout).not.toHaveBeenCalled();
    expect(mocks.tx.billingCheckoutAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "checkout-failed", revision: 8n, status: "FAILED", providerCheckoutId: null },
      data: expect.objectContaining({ status: "EXPIRED", revision: { increment: 1 } }),
    }));
  });

  it("fails closed for a completed or quarantined checkout without entering the deletion transaction", async () => {
    mocks.preflightAttempts.mockResolvedValue([{ id: "checkout-paid", revision: 2n, provider: "stripe-compatible", providerCheckoutId: "cs_paid", status: "COMPLETED" }]);

    await expect(deleteAccount("member-1", "CorrectPassword123!")).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.payment.expireCheckout).not.toHaveBeenCalled();
  });
});
