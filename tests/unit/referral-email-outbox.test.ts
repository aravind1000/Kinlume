import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  emailProviderSend: vi.fn(),
  existingAccount: null as { id: string } | null,
  queueEmail: vi.fn(),
  referralCreate: vi.fn(),
  referralFindFirst: vi.fn(),
  referralUpdate: vi.fn(),
  transaction: vi.fn(),
  userFindUnique: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/server/providers/email", () => ({
  getEmailProvider: () => ({ send: mocks.emailProviderSend }),
}));
vi.mock("@/server/services/engagement-outbox", () => ({ queueEmail: mocks.queueEmail }));
vi.mock("@/lib/config/env", () => ({
  getEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://nexion.example" }),
}));
vi.mock("@/server/services/referral-attribution", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/services/referral-attribution")>();
  return { ...actual, lockReferralEmail: vi.fn() };
});

import { inviteReferral } from "@/server/services/referral-service";

describe("transactional referral invitation jobs", () => {
  const inviter = {
    referralCode: "MIRA-1234",
    profile: { firstName: "Mira" },
  };
  const tx = {
    user: { findUnique: mocks.userFindUnique },
    referral: {
      findFirst: mocks.referralFindFirst,
      create: mocks.referralCreate,
      update: mocks.referralUpdate,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.existingAccount = null;
    mocks.userFindUnique.mockImplementation(async (args: { where: { id?: string; email?: string } }) => (
      args.where.id ? inviter : mocks.existingAccount
    ));
    mocks.referralFindFirst.mockResolvedValue(null);
    mocks.referralCreate.mockResolvedValue({ id: "referral-1", status: "INVITED", inviteRevision: 1 });
    mocks.referralUpdate.mockImplementation(async (args: {
      data: { status: "INVITED" | "CANCELLED"; inviteRevision?: { increment: number } };
      where: { id: string };
    }) => ({
      id: args.where.id,
      status: args.data.status,
      inviteRevision: args.data.inviteRevision ? 5 : 4,
    }));
    mocks.queueEmail.mockResolvedValue({ id: "email-job-1" });
    mocks.transaction.mockImplementation(async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));
  });

  it("creates the referral and encrypted email job in the same transaction", async () => {
    await expect(inviteReferral("inviter-1", " INVITEE@Example.com ")).resolves.toEqual({
      id: "referral-1",
      status: "INVITED",
    });

    expect(mocks.queueEmail).toHaveBeenCalledWith(tx, {
      idempotencyKey: "email.referral:referral-1:1",
      recipient: "invitee@example.com",
      requestedByUserId: "inviter-1",
      category: "CONNECTIONS",
      authorizationType: "REFERRAL",
      sourceId: "referral-1",
      templateKey: "REFERRAL_INVITATION",
      templateVersion: 1,
      templateData: { inviterName: "Mira", referralCode: "MIRA-1234" },
    });
    expect(mocks.emailProviderSend).not.toHaveBeenCalled();
  });

  it("replays a pending invitation from its immutable snapshot without reconstructing the job", async () => {
    mocks.referralFindFirst.mockResolvedValue({ id: "referral-1", status: "INVITED", inviteRevision: 4 });

    await inviteReferral("inviter-1", "invitee@example.com");

    expect(mocks.referralUpdate).not.toHaveBeenCalled();
    expect(mocks.queueEmail).not.toHaveBeenCalled();
  });

  it("increments the invitation revision exactly when a cancelled episode is reinvited", async () => {
    mocks.referralFindFirst.mockResolvedValue({ id: "referral-1", status: "CANCELLED", inviteRevision: 4 });

    await inviteReferral("inviter-1", "invitee@example.com");

    expect(mocks.referralUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "referral-1" },
      data: {
        status: "INVITED",
        code: "MIRA-1234",
        inviteRevision: { increment: 1 },
      },
    }));
    expect(mocks.queueEmail).toHaveBeenCalledWith(tx, expect.objectContaining({
      idempotencyKey: "email.referral:referral-1:5",
    }));
  });

  it.each([
    { priorStatus: "INVITED" as const, existingAccount: { id: "existing-user" }, expectedStatus: "CANCELLED" as const },
    { priorStatus: "CANCELLED" as const, existingAccount: { id: "existing-user" }, expectedStatus: "CANCELLED" as const },
  ])("does not increment revision for $priorStatus -> $expectedStatus", async ({ priorStatus, existingAccount, expectedStatus }) => {
    mocks.existingAccount = existingAccount;
    mocks.referralFindFirst.mockResolvedValue({ id: "referral-1", status: priorStatus, inviteRevision: 4 });

    await inviteReferral("inviter-1", "invitee@example.com");

    expect(mocks.referralUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: { status: expectedStatus, code: "MIRA-1234" },
    }));
    expect(mocks.queueEmail).not.toHaveBeenCalled();
  });

  it("rolls the referral episode back when enqueue fails", async () => {
    const error = new Error("queue unavailable");
    mocks.queueEmail.mockRejectedValueOnce(error);

    await expect(inviteReferral("inviter-1", "invitee@example.com")).rejects.toBe(error);
    expect(mocks.emailProviderSend).not.toHaveBeenCalled();
  });
});
