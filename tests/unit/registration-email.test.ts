import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const mocks = vi.hoisted(() => ({
  analyticsCreateMany: vi.fn(),
  createOpaqueToken: vi.fn(),
  emailProviderSend: vi.fn(),
  enforceRegistrationAdmission: vi.fn(),
  findUnique: vi.fn(),
  queueEmail: vi.fn(),
  lockTokenOwner: vi.fn(),
  recordCurrentLegalAcceptance: vi.fn(),
  referralUpdateMany: vi.fn(),
  transaction: vi.fn(),
  verificationCreate: vi.fn(),
  verificationDeleteMany: vi.fn(),
  userCreate: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.findUnique },
    verificationToken: {
      create: mocks.verificationCreate,
      deleteMany: mocks.verificationDeleteMany,
    },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/auth/password", () => ({ hashPassword: async () => "hashed-password", verifyPassword: vi.fn() }));
vi.mock("@/lib/auth/tokens", () => ({
  createOpaqueToken: mocks.createOpaqueToken,
  hashOpaqueToken: vi.fn(),
}));
vi.mock("@/server/providers/email", () => ({
  getEmailProvider: () => ({ send: mocks.emailProviderSend }),
}));
vi.mock("@/server/services/engagement-outbox", () => ({ queueEmail: mocks.queueEmail }));
vi.mock("@/lib/config/env", () => ({
  getEnv: () => ({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "https://nexion.example" }),
}));
vi.mock("@/server/services/referral-attribution", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/services/referral-attribution")>();
  return { ...actual, lockReferralEmail: vi.fn() };
});
vi.mock("@/server/services/launch-access-service", () => ({
  enforceRegistrationAdmission: mocks.enforceRegistrationAdmission,
  isCurrentLegalAcceptance: vi.fn(),
  recordCurrentLegalAcceptance: mocks.recordCurrentLegalAcceptance,
}));

import {
  createPasswordReset,
  registerUser,
  resendEmailVerification,
} from "@/server/services/auth-service";

describe("transactional authentication email jobs", () => {
  const input = {
    email: "test@example.com",
    password: "ExampleStrong123!",
    firstName: "Test",
    lastName: "Member",
    adultConfirmed: true as const,
    termsVersion: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
    privacyVersion: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
  };
  const registeredUser = {
    id: "registered-user",
    email: input.email,
    role: "USER",
    onboardingCompleted: false,
    emailVerifiedAt: null,
    referralCode: "TEST-REFERRAL",
    profile: { firstName: "Test", lastName: "Member" },
  };
  const tx = {
    $queryRaw: mocks.lockTokenOwner,
    user: { findUnique: vi.fn(), create: mocks.userCreate },
    verificationToken: {
      create: mocks.verificationCreate,
      deleteMany: mocks.verificationDeleteMany,
    },
    analyticsEvent: { createMany: mocks.analyticsCreateMany },
    referral: { updateMany: mocks.referralUpdateMany },
    launchInvitationRedemption: { create: vi.fn() },
  };
  const evidence = () => ({
    acceptedAt: new Date("2026-09-30T10:00:00.000Z"),
    ipHash: null,
    userAgentHash: null,
    evidenceFormatVersion: 1,
    evidenceKeyVersion: 1,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createOpaqueToken.mockReturnValue({
      token: "verification-token-value-123456789",
      tokenHash: "verification-token-hash",
    });
    mocks.enforceRegistrationAdmission.mockResolvedValue(null);
    mocks.findUnique.mockResolvedValue(null);
    tx.user.findUnique.mockResolvedValue(null);
    mocks.userCreate.mockResolvedValue(registeredUser);
    mocks.verificationCreate.mockResolvedValue({ id: "verification-token-1" });
    mocks.queueEmail.mockResolvedValue({ id: "email-job-1" });
    mocks.lockTokenOwner.mockResolvedValue([{ id: "member-1", email: "member@example.com", emailVerifiedAt: null, status: "ACTIVE", now: new Date("2026-09-30T10:00:00.000Z") }]);
    mocks.transaction.mockImplementation(async (operation: unknown) => {
      if (Array.isArray(operation)) return Promise.all(operation);
      if (typeof operation !== "function") throw new Error("Expected a Prisma transaction");
      return (operation as (client: typeof tx) => Promise<unknown>)(tx);
    });
  });

  it("queues registration verification inside the account transaction and reports queue acceptance", async () => {
    const result = await registerUser(input, evidence());

    expect(mocks.queueEmail).toHaveBeenCalledWith(tx, {
      idempotencyKey: "email.verification:verification-token-1",
      recipient: "test@example.com",
      recipientUserId: "registered-user",
      requestedByUserId: "registered-user",
      category: "SECURITY",
      authorizationType: "EMAIL_VERIFICATION_TOKEN",
      sourceId: "verification-token-1",
      templateKey: "EMAIL_VERIFICATION",
      templateVersion: 1,
      templateData: { token: "verification-token-value-123456789" },
    });
    expect(result).toMatchObject({
      user: { id: "registered-user", emailVerifiedAt: null },
      verificationEmailQueued: true,
    });
    expect(result).not.toHaveProperty("verificationEmailSent");
    expect(result).not.toHaveProperty("developmentVerificationToken");
    expect(mocks.emailProviderSend).not.toHaveBeenCalled();
  });

  it("rolls account creation back when registration email enqueue fails", async () => {
    const error = new Error("queue unavailable");
    mocks.queueEmail.mockRejectedValueOnce(error);

    await expect(registerUser(input, evidence())).rejects.toBe(error);
    expect(mocks.emailProviderSend).not.toHaveBeenCalled();
  });

  it("queues password reset token creation and delivery as one transaction", async () => {
    mocks.findUnique.mockResolvedValueOnce({ id: "member-1", email: "member@example.com" });
    mocks.createOpaqueToken.mockReturnValueOnce({ token: "password-reset-token-123456789", tokenHash: "reset-hash" });
    mocks.verificationCreate.mockResolvedValueOnce({ id: "reset-token-1" });

    await expect(createPasswordReset("member@example.com")).resolves.toBeNull();

    expect(mocks.queueEmail).toHaveBeenCalledWith(tx, {
      idempotencyKey: "email.password-reset:reset-token-1",
      recipient: "member@example.com",
      recipientUserId: "member-1",
      category: "SECURITY",
      authorizationType: "PASSWORD_RESET_TOKEN",
      sourceId: "reset-token-1",
      templateKey: "PASSWORD_RESET",
      templateVersion: 1,
      templateData: { token: "password-reset-token-123456789" },
    });
    expect(mocks.lockTokenOwner).toHaveBeenCalledTimes(1);
    expect(mocks.lockTokenOwner.mock.invocationCallOrder[0]).toBeLessThan(mocks.verificationDeleteMany.mock.invocationCallOrder[0]!);
    expect(mocks.emailProviderSend).not.toHaveBeenCalled();
  });

  it("queues verification resend under the new token episode", async () => {
    mocks.findUnique.mockResolvedValueOnce({ id: "member-1", email: "member@example.com", emailVerifiedAt: null });
    mocks.verificationCreate.mockResolvedValueOnce({ id: "verification-token-2" });

    await expect(resendEmailVerification("member-1")).resolves.toBeNull();

    expect(mocks.queueEmail).toHaveBeenCalledWith(tx, {
      idempotencyKey: "email.verification:verification-token-2",
      recipient: "member@example.com",
      recipientUserId: "member-1",
      requestedByUserId: "member-1",
      category: "SECURITY",
      authorizationType: "EMAIL_VERIFICATION_TOKEN",
      sourceId: "verification-token-2",
      templateKey: "EMAIL_VERIFICATION",
      templateVersion: 1,
      templateData: { token: "verification-token-value-123456789" },
    });
    expect(mocks.lockTokenOwner).toHaveBeenCalledTimes(1);
    expect(mocks.lockTokenOwner.mock.invocationCallOrder[0]).toBeLessThan(mocks.verificationDeleteMany.mock.invocationCallOrder[0]!);
  });

  it.each([
    { modelName: "Referral", target: ["recipientId"] },
    { modelName: "Referral", target: ["inviterId", "invitedEmailHash"] },
    { modelName: "User", target: ["referralCode"] },
    { modelName: "Other", target: ["email"] },
  ])("does not mislabel a non-account unique violation: %j", async (meta) => {
    const error = new Prisma.PrismaClientKnownRequestError("Unique constraint", { code: "P2002", clientVersion: "test", meta });
    mocks.transaction.mockRejectedValueOnce(error);
    await expect(registerUser(input, evidence())).rejects.toBe(error);
  });

  it.each([{ modelName: "User", target: ["email"] }, { target: "User_email_key" }])("maps only the User email unique target to account conflict: %j", async (meta) => {
    mocks.transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Unique constraint", { code: "P2002", clientVersion: "test", meta }));
    await expect(registerUser(input, evidence())).rejects.toMatchObject({ code: "CONFLICT", message: "An account with this email already exists" });
  });
});
