import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PasskeyChallenge, UserPasskey } from "@prisma/client";
import type { SessionIdentity } from "@/lib/auth/session";
import { createPasskeyFixture } from "./passkey-fixture";

const mocks = vi.hoisted(() => {
  const database = {
    $queryRaw: vi.fn(), user: { findUnique: vi.fn(), update: vi.fn() }, session: { findFirst: vi.fn(), deleteMany: vi.fn() },
    passkeyChallenge: { findMany: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn(), create: vi.fn() },
    userPasskey: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), count: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() }, auditLog: { create: vi.fn() },
  };
  return { database, password: vi.fn(), createSession: vi.fn(), persistSession: vi.fn(), config: { NODE_ENV: "test", NEXT_PUBLIC_APP_URL: "http://localhost:3000" } };
});
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.database, $transaction: async (callback: (tx: typeof mocks.database) => unknown) => callback(mocks.database) } }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => mocks.config }));
vi.mock("@/lib/auth/password", () => ({ verifyPassword: mocks.password }));
vi.mock("@/lib/auth/session", () => ({ createSessionToken: mocks.createSession, persistSession: mocks.persistSession }));
import { beginPasskeyAuthentication, beginPasskeyRegistration, finishPasskeyAuthentication, finishPasskeyRegistration, listPasskeys, passkeyRelyingParty, removePasskey } from "@/server/services/passkey-service";
const session: SessionIdentity = { userId: "member", sessionId: "browser-session", role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true };
const challenges = new Map<string, PasskeyChallenge>(); const passkeys = new Map<string, UserPasskey>(); const db = mocks.database;
const user = { id: session.userId, email: "member@example.test", passwordHash: "test-hash", status: "ACTIVE", role: "USER", emailVerifiedAt: null, onboardingCompleted: false, adultEligibilityConfirmedAt: null, legalAcceptances: [], profile: null };
beforeEach(() => {
  vi.resetAllMocks(); challenges.clear(); passkeys.clear(); mocks.config.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  mocks.password.mockResolvedValue(true); mocks.createSession.mockResolvedValue("signed-session");
  db.user.findUnique.mockResolvedValue({ ...user }); db.$queryRaw.mockResolvedValue([{ id: session.userId, status: "ACTIVE" }]); db.session.findFirst.mockResolvedValue({ id: session.sessionId });
  db.passkeyChallenge.findMany.mockResolvedValue([]);
  db.passkeyChallenge.create.mockImplementation(({ data }: { data: PasskeyChallenge }) => {
    const row = { ...data, userId: data.userId ?? null, sessionId: data.sessionId ?? null, createdAt: new Date() }; challenges.set(row.tokenHash, row); return row;
  });
  db.passkeyChallenge.findUnique.mockImplementation(({ where }: { where: { tokenHash: string } }) => challenges.get(where.tokenHash) ?? null);
  db.passkeyChallenge.deleteMany.mockImplementation(({ where }: { where: { tokenHash?: string; expiresAt?: { gt: Date } } }) => {
    const row = typeof where.tokenHash === "string" ? challenges.get(where.tokenHash) : undefined;
    if (row && (!where.expiresAt?.gt || row.expiresAt > where.expiresAt.gt)) { challenges.delete(row.tokenHash); return { count: 1 }; } return { count: 0 };
  });
  db.userPasskey.findMany.mockImplementation(() => [...passkeys.values()]); db.userPasskey.count.mockImplementation(() => passkeys.size);
  db.userPasskey.create.mockImplementation(({ data }: { data: UserPasskey }) => { const row = { ...data, id: "passkey-id", createdAt: new Date(), lastUsedAt: null }; passkeys.set(row.credentialId, row); return row; });
  db.userPasskey.findUnique.mockImplementation(({ where }: { where: { credentialId: string } }) => passkeys.get(where.credentialId) ?? null);
  db.userPasskey.updateMany.mockImplementation(({ where, data }: { where: { id: string; counter: bigint }; data: Partial<UserPasskey> }) => {
    const entry = [...passkeys.values()].find((key) => key.id === where.id && key.counter === where.counter); if (!entry) return { count: 0 }; Object.assign(entry, data); return { count: 1 };
  }); db.userPasskey.deleteMany.mockResolvedValue({ count: 1 });
});
async function enrolled() { const fixture = createPasskeyFixture(); const begin = await beginPasskeyRegistration(session, "password"); await finishPasskeyRegistration(session, begin.token, fixture.registration(begin.options.challenge)); return { fixture, handle: begin.options.user.id }; }

describe("real WebAuthn cryptographic verification with guarded persistence", () => {
  it("requires password recheck and creates private bounded single-use enrollment challenges", async () => {
    const result = await beginPasskeyRegistration(session, "current-password");
    expect(mocks.password).toHaveBeenCalledWith("current-password", "test-hash");
    expect(result.options).toMatchObject({ rp: { id: "localhost", name: "Kinlume" }, authenticatorSelection: { userVerification: "required", residentKey: "required" }, attestation: "none" });
    const saved = [...challenges.values()][0]!; expect(saved.tokenHash).not.toBe(result.token); expect(saved).toMatchObject({ purpose: "REGISTER", userId: "member", sessionId: "browser-session" });
    expect(saved.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(300_000); expect(db.passkeyChallenge.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }));
  });
  it("verifies actual ES256 proofs and atomically issues the normal gated session", async () => {
    const { fixture, handle } = await enrolled(); const begin = await beginPasskeyAuthentication();
    expect(begin.options).toMatchObject({ rpId: "localhost", userVerification: "required" }); expect(begin.options.allowCredentials ?? []).toEqual([]);
    const result = await finishPasskeyAuthentication(begin.token, fixture.authentication(begin.options.challenge, handle));
    expect(result.user).toMatchObject({ id: "member", emailVerifiedAt: null, onboardingCompleted: false, legalAcceptanceCurrent: false });
    expect(result.user).not.toHaveProperty("legalAcceptances"); expect(result.user).not.toHaveProperty("adultEligibilityConfirmedAt");
    expect(mocks.createSession).toHaveBeenCalledWith({ userId: "member", role: "USER", emailVerified: false, onboardingCompleted: false }); expect(mocks.persistSession).toHaveBeenCalledWith("member", "signed-session", db);
    expect(passkeys.get(fixture.id)?.counter).toBe(1n); expect(passkeys.get(fixture.id)?.lastUsedAt).toBeInstanceOf(Date);
  });
  it.each([{ origin: "https://phishing.example" }, { rpID: "other.example" }, { verified: false }])("rejects registration origin/RP/UV mismatch %j", async (override) => {
    const fixture = createPasskeyFixture(); const begin = await beginPasskeyRegistration(session, "password");
    await expect(finishPasskeyRegistration(session, begin.token, fixture.registration(begin.options.challenge, override))).rejects.toMatchObject({ status: 401 }); expect(passkeys.size).toBe(0); expect(challenges.size).toBe(0);
  });
  it.each([{ origin: "https://phishing.example" }, { rpID: "other.example" }, { verified: false }, { backedUp: true }])("rejects authentication origin/RP/UV/immutable backup mismatch %j", async (override) => {
    const { fixture, handle } = await enrolled(); const begin = await beginPasskeyAuthentication();
    await expect(finishPasskeyAuthentication(begin.token, fixture.authentication(begin.options.challenge, handle, override))).rejects.toMatchObject({ status: 401 }); expect(mocks.persistSession).not.toHaveBeenCalled(); expect(challenges.size).toBe(0);
  });
  it("rejects wrong user handle, unknown key, and corrupt signature", async () => {
    const { fixture, handle } = await enrolled();
    for (const failure of ["handle", "credential", "signature"]) { const begin = await beginPasskeyAuthentication(); const input = fixture.authentication(begin.options.challenge, handle);
      if (failure === "handle") input.response.response.userHandle = "another-user"; if (failure === "credential") input.response.id = "unknown-credential"; if (failure === "signature") input.response.response.signature = "bad-signature";
      await expect(finishPasskeyAuthentication(begin.token, input)).rejects.toMatchObject({ status: 401 }); }
    expect(mocks.persistSession).not.toHaveBeenCalled();
  });
  it("rejects missing browser binding, expiration and replay", async () => {
    const { fixture, handle } = await enrolled(); const begin = await beginPasskeyAuthentication(); const proof = fixture.authentication(begin.options.challenge, handle);
    await expect(finishPasskeyAuthentication(undefined, proof)).rejects.toMatchObject({ status: 401 }); await expect(finishPasskeyAuthentication("x".repeat(43), proof)).rejects.toMatchObject({ status: 401 });
    const record = [...challenges.values()][0]!; record.expiresAt = new Date(0); await expect(finishPasskeyAuthentication(begin.token, proof)).rejects.toMatchObject({ status: 401 }); record.expiresAt = new Date(Date.now() + 300_000);
    await finishPasskeyAuthentication(begin.token, proof); await expect(finishPasskeyAuthentication(begin.token, proof)).rejects.toMatchObject({ status: 401 }); expect(mocks.persistSession).toHaveBeenCalledTimes(1);
  });
  it("enforces counters and concurrent key removal", async () => {
    const { fixture, handle } = await enrolled(); const first = await beginPasskeyAuthentication(); await finishPasskeyAuthentication(first.token, fixture.authentication(first.options.challenge, handle, { counter: 2 }));
    const second = await beginPasskeyAuthentication(); await expect(finishPasskeyAuthentication(second.token, fixture.authentication(second.options.challenge, handle, { counter: 1 }))).rejects.toMatchObject({ status: 401 });
    db.userPasskey.updateMany.mockResolvedValueOnce({ count: 0 }); const third = await beginPasskeyAuthentication(); await expect(finishPasskeyAuthentication(third.token, fixture.authentication(third.options.challenge, handle, { counter: 3 }))).rejects.toMatchObject({ status: 401 }); expect(mocks.persistSession).toHaveBeenCalledTimes(1);
  });
  it("rejects disabled owners and revoked enrollment sessions after valid proof", async () => {
    const { fixture, handle } = await enrolled(); const begin = await beginPasskeyAuthentication(); db.$queryRaw.mockResolvedValueOnce([{ id: "member", status: "SUSPENDED" }]);
    await expect(finishPasskeyAuthentication(begin.token, fixture.authentication(begin.options.challenge, handle))).rejects.toMatchObject({ status: 401 });
    const registration = await beginPasskeyRegistration(session, "password"); db.session.findFirst.mockResolvedValueOnce(null);
    await expect(finishPasskeyRegistration(session, registration.token, createPasskeyFixture().registration(registration.options.challenge))).rejects.toMatchObject({ status: 401 }); expect(mocks.persistSession).not.toHaveBeenCalled();
  });
  it("rejects another session or purpose's enrollment challenge", async () => {
    const begin = await beginPasskeyRegistration(session, "password"); const proof = createPasskeyFixture().registration(begin.options.challenge);
    await expect(finishPasskeyRegistration({ ...session, sessionId: "other-browser" }, begin.token, proof)).rejects.toMatchObject({ status: 401 });
    [...challenges.values()][0]!.purpose = "AUTHENTICATE"; await expect(finishPasskeyRegistration(session, begin.token, proof)).rejects.toMatchObject({ status: 401 }); expect(passkeys.size).toBe(0);
  });
  it("rejects stale password proof and enforces device limit at commit", async () => {
    mocks.password.mockResolvedValueOnce(false); await expect(beginPasskeyRegistration(session, "wrong")).rejects.toMatchObject({ status: 401 });
    db.user.findUnique.mockResolvedValueOnce(user).mockResolvedValueOnce(user).mockResolvedValueOnce({ passwordHash: "changed" }); await expect(beginPasskeyRegistration(session, "old")).rejects.toMatchObject({ status: 401 });
    const begin = await beginPasskeyRegistration(session, "current"); db.userPasskey.count.mockResolvedValueOnce(10); await expect(finishPasskeyRegistration(session, begin.token, createPasskeyFixture().registration(begin.options.challenge))).rejects.toMatchObject({ status: 409 });
  });
  it("deletes only owned keys and revokes other sessions", async () => {
    await expect(removePasskey(session, "key", "password")).resolves.toEqual({ deleted: true, otherSessionsRevoked: true }); expect(db.userPasskey.deleteMany).toHaveBeenCalledWith({ where: { id: "key", userId: "member" } }); expect(db.session.deleteMany).toHaveBeenCalledWith({ where: { userId: "member", id: { not: "browser-session" } } });
    db.userPasskey.deleteMany.mockResolvedValueOnce({ count: 0 }); await expect(removePasskey(session, "someone-elses", "password")).rejects.toMatchObject({ status: 404 });
  });
  it("only selects safe metadata and derives RP from secure canonical config", async () => {
    await listPasskeys("member"); expect(db.userPasskey.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ select: { id: true, name: true, createdAt: true, lastUsedAt: true, deviceType: true, backedUp: true }, take: 10 }));
    mocks.config.NEXT_PUBLIC_APP_URL = "http://192.168.1.5:3000"; expect(() => passkeyRelyingParty()).toThrow("Passkeys require HTTPS"); mocks.config.NEXT_PUBLIC_APP_URL = "https://kinlume.example"; expect(passkeyRelyingParty()).toEqual({ rpID: "kinlume.example", origin: "https://kinlume.example" });
  });
});
