import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPasskeyFixture } from "../unit/passkey-fixture";
import type { SessionIdentity } from "@/lib/auth/session";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.pathname !== "/nexus_test" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || [...url.searchParams].some(([key, value]) => key !== "schema" || value !== "public")) throw new Error("Passkey tests require isolated loopback nexus_test/public");
}
(databaseUrl ? describe : describe.skip)("persisted WebAuthn enrollment, login and revocation", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let service: typeof import("@/server/services/passkey-service");
  let auth: typeof import("@/server/services/auth-service");
  let tokenHelpers: typeof import("@/lib/auth/tokens");
  let passwordHash: string;
  let session: SessionIdentity;
  const password = "Synthetic-Passkey-Test-Password-731!";
  const ownedChallenges = new Set<string>(); const ownedUsers = new Set<string>();
  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Passkey tests require guarded test process tree");
    process.env.DATABASE_URL = databaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    service = await import("@/server/services/passkey-service"); auth = await import("@/server/services/auth-service"); tokenHelpers = await import("@/lib/auth/tokens");
    passwordHash = await (await import("@/lib/auth/password")).hashPassword(password);
  });
  beforeEach(async () => {
    const id = `passkey-test-${randomUUID()}`; ownedUsers.add(id);
    await prisma.user.create({ data: { id, email: `${id}@nexus.test`, passwordHash, referralCode: id, emailVerifiedAt: new Date(), onboardingCompleted: true } });
    const browser = await prisma.session.create({ data: { userId: id, sessionToken: `synthetic-${randomUUID()}`, expires: new Date(Date.now() + 600_000) } });
    session = { userId: id, sessionId: browser.id, role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true };
  });
  afterEach(async () => {
    await prisma.passkeyChallenge.deleteMany({ where: { tokenHash: { in: [...ownedChallenges] } } }); ownedChallenges.clear();
    await prisma.user.deleteMany({ where: { id: { in: [...ownedUsers] } } }); ownedUsers.clear();
  });
  afterAll(async () => { await prisma?.$disconnect(); });
  const remember = <T extends { token: string }>(result: T) => { ownedChallenges.add(tokenHelpers.hashOpaqueToken(result.token)); return result; };
  async function enrolled() {
    const fixture = createPasskeyFixture(); const begin = remember(await service.beginPasskeyRegistration(session, password));
    const passkey = await service.finishPasskeyRegistration(session, begin.token, fixture.registration(begin.options.challenge, { origin: service.passkeyRelyingParty().origin, rpID: service.passkeyRelyingParty().rpID }));
    return { fixture, handle: begin.options.user.id, passkey };
  }
  const proof = (fixture: ReturnType<typeof createPasskeyFixture>, challenge: string, handle: string) => fixture.authentication(challenge, handle, { origin: service.passkeyRelyingParty().origin, rpID: service.passkeyRelyingParty().rpID });

  it("stores public key metadata, persists a real session and consumes concurrent replay exactly once", async () => {
    const { fixture, handle } = await enrolled(); const begin = remember(await service.beginPasskeyAuthentication()); const input = proof(fixture, begin.options.challenge, handle);
    const outcomes = await Promise.allSettled([service.finishPasskeyAuthentication(begin.token, input), service.finishPasskeyAuthentication(begin.token, input)]);
    expect(outcomes.filter((item) => item.status === "fulfilled")).toHaveLength(1); expect(outcomes.filter((item) => item.status === "rejected")).toHaveLength(1);
    expect(await prisma.session.count({ where: { userId: session.userId } })).toBe(2);
    const key = await prisma.userPasskey.findUniqueOrThrow({ where: { credentialId: fixture.id } }); expect(key.counter).toBe(1n); expect(key.lastUsedAt).toBeInstanceOf(Date);
    const result = outcomes.find((item) => item.status === "fulfilled"); if (result?.status === "fulfilled") expect(result.value.user).not.toHaveProperty("passwordHash");
  });
  it("deleting the enrollment session invalidates its unfinished challenge", async () => {
    const fixture = createPasskeyFixture(); const begin = remember(await service.beginPasskeyRegistration(session, password));
    await prisma.session.delete({ where: { id: session.sessionId } });
    expect(await prisma.passkeyChallenge.findUnique({ where: { tokenHash: tokenHelpers.hashOpaqueToken(begin.token) } })).toBeNull();
    await expect(service.finishPasskeyRegistration(session, begin.token, fixture.registration(begin.options.challenge))).rejects.toMatchObject({ status: 401 });
  });
  it("password recovery revokes passkeys and pending enrollment while ordinary password login remains valid", async () => {
    const { fixture, handle } = await enrolled(); const begin = remember(await service.beginPasskeyAuthentication());
    const reset = tokenHelpers.createOpaqueToken();
    await prisma.verificationToken.create({ data: { userId: session.userId, tokenHash: reset.tokenHash, type: "PASSWORD_RESET", expiresAt: new Date(Date.now() + 60_000) } });
    await auth.resetPassword(reset.token, `${password}replacement`);
    expect(await prisma.userPasskey.count({ where: { userId: session.userId } })).toBe(0); expect(await prisma.session.count({ where: { userId: session.userId } })).toBe(0);
    await expect(service.finishPasskeyAuthentication(begin.token, proof(fixture, begin.options.challenge, handle))).rejects.toMatchObject({ status: 401 });
    await expect(auth.authenticateUser(`${session.userId}@nexus.test`, `${password}replacement`)).resolves.toMatchObject({ id: session.userId });
  });
  it("removes the credential, keeps current password-confirmed session and revokes other browsers", async () => {
    const { fixture, handle, passkey } = await enrolled(); const begin = remember(await service.beginPasskeyAuthentication());
    await service.finishPasskeyAuthentication(begin.token, proof(fixture, begin.options.challenge, handle));
    await expect(service.removePasskey(session, passkey.id, password)).resolves.toEqual({ deleted: true, otherSessionsRevoked: true });
    expect(await prisma.userPasskey.count({ where: { userId: session.userId } })).toBe(0);
    expect(await prisma.session.findMany({ where: { userId: session.userId }, select: { id: true } })).toEqual([{ id: session.sessionId }]);
  });
});
