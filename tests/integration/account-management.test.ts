import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl && !["/nexus_test", "/nexus_e2e"].includes(new URL(databaseUrl).pathname)) throw new Error("Account tests require a disposable nexus_test/nexus_e2e database.");

describe.skipIf(!databaseUrl)("account management and editable identity graph", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let accounts: typeof import("@/server/services/account-service");
  let profiles: typeof import("@/server/services/profile-service");
  let sessions: typeof import("@/lib/auth/session");
  const marker = crypto.randomUUID();
  const password = "PrivateNexus123!";
  const replacement = "ChangedNexus123!";
  const privateIpEvidenceHash = "a".repeat(64);
  const privateUserAgentEvidenceHash = "b".repeat(64);
  const users: string[] = [];
  let token = "";
  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    accounts = await import("@/server/services/account-service");
    profiles = await import("@/server/services/profile-service");
    sessions = await import("@/lib/auth/session");
    const { hashPassword } = await import("@/lib/auth/password");
    const passwordHash = await hashPassword(password);
    const acceptedAt = new Date();
    const documents = await prisma.legalDocumentVersion.findMany({
      where: {
        OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({ kind: document.kind, version: document.version })),
      },
      select: { id: true },
    });
    if (documents.length !== 2) throw new Error("Account integration tests require the current legal document catalog.");
    for (let index = 0; index < 2; index++) {
      const user = await prisma.user.create({ data: {
        email: `account-${marker}-${index}@nexus.test`,
        referralCode: `account-${marker}-${index}`,
        passwordHash,
        emailVerifiedAt: acceptedAt,
        adultEligibilityConfirmedAt: acceptedAt,
        onboardingCompleted: true,
        profile: { create: { firstName: "Account", lastName: "Test" } },
        preference: { create: {} },
        legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({
          documentVersionId,
          acceptedAt,
          evidenceFormatVersion: 1,
          evidenceKeyVersion: 1,
          ipHash: privateIpEvidenceHash,
          userAgentHash: privateUserAgentEvidenceHash,
        })) },
      } });
      users.push(user.id);
    }
    token = await sessions.createSessionToken({ userId: users[0]!, role: "USER", emailVerified: true, onboardingCompleted: true });
    await sessions.persistSession(users[0]!, token);
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.skill.deleteMany({ where: { name: `Account skill ${marker}` } });
    await prisma.goal.deleteMany({ where: { name: `Account goal ${marker}` } });
    await prisma.$disconnect();
  });

  it("replaces only supplied graph lists and preserves other members' shared entries", async () => {
    const skill = { name: `Account skill ${marker}`, visibility: "PUBLIC" as const, proficiency: "ADVANCED" as const };
    await profiles.updateOwnProfile(users[0]!, { identityGraph: { skills: [skill], goals: [{ name: `Account goal ${marker}`, visibility: "PRIVATE" }] } });
    await profiles.updateOwnProfile(users[1]!, { identityGraph: { skills: [skill] } });
    await profiles.updateOwnProfile(users[0]!, { identityGraph: { skills: [] } });
    const first = await profiles.getOwnProfile(users[0]!);
    const second = await profiles.getOwnProfile(users[1]!);
    expect(first.skills).toHaveLength(0);
    expect(first.goals).toHaveLength(1);
    expect(second.skills).toHaveLength(1);
  });
  it("preserves distinct skill names with colliding readable slugs across repeated saves", async () => {
    const names = [`C++ collision ${marker}`, `C# collision ${marker}`, `C collision ${marker}`];
    const skills = names.map((name) => ({ name, visibility: "PRIVATE" as const, proficiency: "ADVANCED" as const }));
    try {
      await profiles.updateOwnProfile(users[1]!, { identityGraph: { skills } });
      const first = await profiles.getOwnProfile(users[1]!);
      expect(first.skills.map((row) => row.skill.name).sort()).toEqual([...names].sort());
      const originalIds = first.skills.map((row) => row.skillId).sort();
      expect(new Set(originalIds).size).toBe(3);
      await profiles.updateOwnProfile(users[1]!, { identityGraph: { skills: [...skills].reverse() } });
      expect((await profiles.getOwnProfile(users[1]!)).skills.map((row) => row.skillId).sort()).toEqual(originalIds);
      await expect(profiles.updateOwnProfile(users[1]!, { identityGraph: { skills: [{ name: "<br>", visibility: "PRIVATE" }] } })).rejects.toMatchObject({ status: 400 });
      expect((await profiles.getOwnProfile(users[1]!)).skills).toHaveLength(3);
    } finally {
      await prisma.userSkill.deleteMany({ where: { userId: users[1]!, skill: { name: { in: names } } } });
      await prisma.skill.deleteMany({ where: { name: { in: names }, users: { none: {} } } });
    }
  });
  it("preserves a completed goal when a profile save omits its status", async () => {
    const name = `Completed goal ${marker}`;
    try {
      await profiles.updateOwnProfile(users[1]!, { identityGraph: { goals: [{ name, visibility: "PRIVATE", status: "COMPLETED" }] } });
      await profiles.updateOwnProfile(users[1]!, { headline: "Edited headline", identityGraph: { goals: [{ name, visibility: "PRIVATE" }] } });
      const profile = await profiles.getOwnProfile(users[1]!);
      expect(profile.goals.find((row) => row.goal.name === name)?.status).toBe("COMPLETED");
      await profiles.updateOwnProfile(users[1]!, { identityGraph: { goals: [{ name, visibility: "PRIVATE", status: "PAUSED" }] } });
      expect((await profiles.getOwnProfile(users[1]!)).goals.find((row) => row.goal.name === name)?.status).toBe("PAUSED");
    } finally {
      await prisma.userGoal.deleteMany({ where: { userId: users[1]!, goal: { name } } });
      await prisma.goal.deleteMany({ where: { name, users: { none: {} } } });
    }
  });
  it("requires the current password for export and omits credentials from data", async () => {
    const privateReferralEmailHash = "c".repeat(64);
    await prisma.referral.create({
      data: {
        inviterId: users[0]!,
        code: `ACCOUNT-${marker}`,
        invitedEmailHash: privateReferralEmailHash,
      },
    });
    await expect(accounts.exportAccount(users[0]!, "wrong")).rejects.toMatchObject({ status: 401 });
    const exported = await accounts.exportAccount(users[0]!, password);
    expect(exported.account.id).toBe(users[0]);
    expect(JSON.stringify(exported)).not.toMatch(/passwordHash|sessionToken|verificationTokens/);
    expect(exported.account.adultEligibilityConfirmedAt).toBeInstanceOf(Date);
    expect(exported.account.legalAcceptances).toHaveLength(2);
    expect(exported.account.legalAcceptances.map(({ documentVersion }) => documentVersion.kind).sort()).toEqual(["PRIVACY", "TERMS"]);
    expect(JSON.stringify(exported)).not.toContain(privateIpEvidenceHash);
    expect(JSON.stringify(exported)).not.toContain(privateUserAgentEvidenceHash);
    expect(JSON.stringify(exported)).not.toContain(privateReferralEmailHash);
    expect(JSON.stringify(exported)).not.toMatch(/invitedEmailHash|ipHash|userAgentHash|evidenceFormatVersion|evidenceKeyVersion|contentHash/);
    expect(exported.account.goals).toHaveLength(1);
  });
  it("changes passwords and revokes every existing session", async () => {
    await expect(accounts.changeAccountPassword(users[0]!, "wrong", replacement)).rejects.toMatchObject({ status: 401 });
    expect(await sessions.resolveSessionToken(token)).not.toBeNull();
    await accounts.changeAccountPassword(users[0]!, password, replacement);
    expect(await sessions.resolveSessionToken(token)).toBeNull();
    await expect(accounts.exportAccount(users[0]!, password)).rejects.toMatchObject({ status: 401 });
    expect((await accounts.exportAccount(users[0]!, replacement)).account.id).toBe(users[0]);
  });
  it("deletes the authenticated account and its graph while retaining another member", async () => {
    await expect(accounts.deleteAccount(users[0]!, password)).rejects.toMatchObject({ status: 401 });
    const circle = await prisma.circle.create({ data: { creatorId: users[0]!, name: `Account ${marker}`, slug: `account-${marker}`, description: "Deletion fixture", category: "Testing", rules: "Be considerate" } });
    const group = await prisma.conversation.create({ data: { circleId: circle.id, kind: "CIRCLE", title: "Private group title", participants: { create: [{ userId: users[0]! }, { userId: users[1]! }] } } });
    const direct = await prisma.conversation.create({ data: { kind: "DIRECT", title: "Personal context", participants: { create: [{ userId: users[0]! }, { userId: users[1]! }] } } });
    const expiresAt = new Date(Date.now() + 60_000);
    const ownEvent = await prisma.engagementEvent.create({ data: {
      recipientId: users[0]!, actorId: users[1]!, eventType: "MESSAGE_CREATED", sourceType: "MESSAGE",
      sourceId: `own-${marker}`, idempotencyKey: `account-own-${marker}`, payload: {}, expiresAt,
    } });
    const actorEvent = await prisma.engagementEvent.create({ data: {
      recipientId: users[1]!, actorId: users[0]!, eventType: "MESSAGE_CREATED", sourceType: "MESSAGE",
      sourceId: `actor-${marker}`, idempotencyKey: `account-actor-${marker}`, payload: {}, expiresAt,
    } });
    const queueEnvelope = {
      cryptoVersion: 1,
      encryptionKeyId: "test-key",
      encryptedPayload: Buffer.from("encrypted-personal-data"),
      nonce: Buffer.alloc(12, 1),
      authTag: Buffer.alloc(16, 2),
    } as const;
    const receivedJob = await prisma.emailJob.create({ data: {
      idempotencyKey: `account-received-${marker}`, inputDigest: "a".repeat(64),
      recipientUserId: users[0]!, requestedByUserId: users[1]!, category: "MESSAGES",
      templateKey: "CONNECTION_REQUEST", templateVersion: 1, authorizationType: "CONNECTION_REQUEST",
      sourceId: `received-${marker}`, ...queueEnvelope,
    } });
    const requestedJob = await prisma.emailJob.create({ data: {
      idempotencyKey: `account-requested-${marker}`, inputDigest: "b".repeat(64),
      recipientUserId: users[1]!, requestedByUserId: users[0]!, category: "MESSAGES",
      templateKey: "CONNECTION_REQUEST", templateVersion: 1, authorizationType: "CONNECTION_REQUEST",
      sourceId: `requested-${marker}`, ...queueEnvelope,
    } });
    const dispatchEnvelope = {
      deliveryMode: "IMMEDIATE" as const,
      category: "MESSAGES" as const,
      templateKey: "CONNECTION_REQUEST",
      templateVersion: 1,
      membershipDigest: "c".repeat(64),
      memberCount: 1,
      cryptoVersion: 1,
      encryptionKeyId: "test-key",
      encryptedMessage: Buffer.from("encrypted-rendered-message"),
      nonce: Buffer.alloc(12, 3),
      authTag: Buffer.alloc(16, 4),
    };
    const [receivedDispatch, requestedDispatch] = await prisma.$transaction(async (tx) => {
      const first = await tx.emailDispatch.create({ data: {
        recipientUserId: users[0]!, providerIdempotencyKey: `account-received-${marker}`,
        ...dispatchEnvelope,
        items: { create: { emailJobId: receivedJob.id, ordinal: 1 } },
      } });
      const second = await tx.emailDispatch.create({ data: {
        recipientUserId: users[1]!, providerIdempotencyKey: `account-requested-${marker}`,
        ...dispatchEnvelope,
        items: { create: { emailJobId: requestedJob.id, ordinal: 1 } },
      } });
      const membershipSealedAt = new Date();
      await tx.emailDispatch.updateMany({ where: { id: { in: [first.id, second.id] } }, data: { membershipSealedAt } });
      return [first, second] as const;
    });
    await accounts.deleteAccount(users[0]!, replacement);
    expect(await prisma.user.findUnique({ where: { id: users[0] } })).toBeNull();
    expect(await prisma.userGoal.count({ where: { userId: users[0] } })).toBe(0);
    expect(await prisma.user.findUnique({ where: { id: users[1] } })).not.toBeNull();
    expect(await prisma.conversation.findUnique({ where: { id: group.id } })).toBeNull();
    expect(await prisma.conversation.findUnique({ where: { id: direct.id } })).toMatchObject({ status: "ARCHIVED", title: null });
    expect(await prisma.engagementEvent.findUnique({ where: { id: ownEvent.id } })).toBeNull();
    expect(await prisma.engagementEvent.findUnique({ where: { id: actorEvent.id } })).toMatchObject({ actorId: null, payload: {} });
    expect(await prisma.emailJob.findUnique({ where: { id: receivedJob.id } })).toMatchObject({
      status: "SUPPRESSED", recipientUserId: null, requestedByUserId: users[1],
      encryptedPayload: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null,
    });
    expect(await prisma.emailJob.findUnique({ where: { id: requestedJob.id } })).toMatchObject({
      status: "SUPERSEDED", recipientUserId: users[1], requestedByUserId: null,
      encryptedPayload: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null,
    });
    expect(await prisma.emailDispatch.findUnique({ where: { id: receivedDispatch.id } })).toMatchObject({
      status: "SUPPRESSED", recipientUserId: null, encryptedMessage: null, nonce: null, authTag: null,
    });
    expect(await prisma.emailDispatch.findUnique({ where: { id: requestedDispatch.id } })).toMatchObject({
      status: "SUPERSEDED", recipientUserId: users[1], encryptedMessage: null, nonce: null, authTag: null,
    });
    await prisma.conversation.delete({ where: { id: direct.id } });
    await prisma.emailDispatch.deleteMany({ where: { id: { in: [receivedDispatch.id, requestedDispatch.id] } } });
    await prisma.emailJob.deleteMany({ where: { id: { in: [receivedJob.id, requestedJob.id] } } });
    await prisma.engagementEvent.deleteMany({ where: { id: actorEvent.id } });
  });
});
