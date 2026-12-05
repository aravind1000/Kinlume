import { beforeEach, describe, expect, it, vi } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const database = vi.hoisted(() => ({ findUser: vi.fn(), updateUser: vi.fn() }));
const passwords = vi.hoisted(() => ({ verify: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    user: { findUnique: database.findUser, update: database.updateUser },
  },
}));
vi.mock("@/lib/auth/password", () => ({ hashPassword: vi.fn(), verifyPassword: passwords.verify }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => ({ NODE_ENV: "test", NEXT_PUBLIC_APP_URL: "http://localhost:3000" }) }));

import { authenticateUser } from "@/server/services/auth-service";

function acceptance(kind: "TERMS" | "PRIVACY") {
  const document = CURRENT_LEGAL_DOCUMENTS[kind];
  return {
    documentVersion: {
      kind: document.kind,
      version: document.version,
      contentHash: document.contentHash,
      effectiveAt: new Date(document.effectiveAt),
    },
  };
}

function persistedUser() {
  return {
    id: "member-1",
    email: "member@example.com",
    passwordHash: "hashed-password",
    role: "USER" as const,
    status: "ACTIVE" as const,
    onboardingCompleted: true,
    emailVerifiedAt: new Date("2026-09-29T10:00:00.000Z"),
    adultEligibilityConfirmedAt: new Date("2026-09-29T09:00:00.000Z"),
    legalAcceptances: [acceptance("TERMS"), acceptance("PRIVACY")],
    profile: { firstName: "Test", lastName: "Member", avatarUrl: null },
  };
}

describe("login legal state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    passwords.verify.mockResolvedValue(true);
    database.updateUser.mockResolvedValue({});
  });

  it("returns current persisted legal state without exposing legal evidence or internal rows", async () => {
    database.findUser.mockResolvedValue(persistedUser());

    const result = await authenticateUser("member@example.com", "ExamplePassword123!");

    expect(result).toMatchObject({ id: "member-1", legalAcceptanceCurrent: true });
    expect(result).not.toHaveProperty("passwordHash");
    expect(result).not.toHaveProperty("adultEligibilityConfirmedAt");
    expect(result).not.toHaveProperty("legalAcceptances");
  });

  it("fails closed when one current document acceptance is absent", async () => {
    const user = persistedUser();
    user.legalAcceptances = [acceptance("TERMS")];
    database.findUser.mockResolvedValue(user);

    await expect(authenticateUser("member@example.com", "ExamplePassword123!"))
      .resolves.toMatchObject({ legalAcceptanceCurrent: false });
  });

  it.each([null, undefined, ""])("cannot authenticate a passwordless account through the dummy hash: %s", async (passwordHash) => {
    database.findUser.mockResolvedValue({ ...persistedUser(), passwordHash });
    // Simulate the strongest regression: even a matching timing-only hash must
    // not turn an OAuth-only or demonstration account into a password login.
    passwords.verify.mockResolvedValue(true);

    await expect(authenticateUser("member@example.com", "ExamplePassword123!"))
      .rejects.toMatchObject({ status: 401, message: "Invalid email or password" });

    expect(passwords.verify).toHaveBeenCalledTimes(1);
    expect(database.updateUser).not.toHaveBeenCalled();
  });

  it("still compares a missing account without treating a dummy match as an account", async () => {
    database.findUser.mockResolvedValue(null);
    passwords.verify.mockResolvedValue(true);

    await expect(authenticateUser("missing@example.com", "ExamplePassword123!"))
      .rejects.toMatchObject({ status: 401, message: "Invalid email or password" });
    expect(passwords.verify).toHaveBeenCalledTimes(1);
    expect(database.updateUser).not.toHaveBeenCalled();
  });

  it("rejects the wrong password for a normal account without updating activity", async () => {
    database.findUser.mockResolvedValue(persistedUser());
    passwords.verify.mockResolvedValue(false);

    await expect(authenticateUser("member@example.com", "WrongPassword123!"))
      .rejects.toMatchObject({ status: 401, message: "Invalid email or password" });
    expect(passwords.verify).toHaveBeenCalledWith("WrongPassword123!", "hashed-password");
    expect(database.updateUser).not.toHaveBeenCalled();
  });
});
