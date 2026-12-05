import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const target = new URL(testDatabaseUrl);
  if (target.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)) {
    throw new Error("Transactional engagement tests require the disposable loopback nexus_test database.");
  }
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("transactional engagement durability", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let outbox: typeof import("@/server/services/engagement-outbox");
  let auth: typeof import("@/server/services/auth-service");
  const suffix = crypto.randomUUID().replaceAll("-", "");
  const userIds: string[] = [];
  const userEmails: string[] = [];
  const keyring = {
    activeKeyId: "integration-active",
    keys: new Map([["integration-active", Buffer.alloc(32, 11)]]),
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    outbox = await import("@/server/services/engagement-outbox");
    auth = await import("@/server/services/auth-service");
    for (const label of ["actor", "recipient", "alternate", "unverified"]) {
      const email = `engagement-${label}-${suffix}@example.test`;
      const user = await prisma.user.create({
        data: {
          email,
          referralCode: `ENG-${label.toUpperCase()}-${suffix.slice(0, 12)}`,
          emailVerifiedAt: label === "unverified" ? null : new Date(),
        },
        select: { id: true },
      });
      userIds.push(user.id);
      userEmails.push(email);
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.emailJob.deleteMany({ where: { OR: [{ recipientUserId: { in: userIds } }, { requestedByUserId: { in: userIds } }] } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  function notificationInput(key: string) {
    return {
      idempotencyKey: key,
      recipientId: userIds[1]!,
      actorId: userIds[0]!,
      type: "MESSAGE_CREATED" as const,
      sourceType: "MESSAGE" as const,
      sourceId: `message-${suffix}`,
      payload: { conversationId: `conversation-${suffix}`, messageId: `message-${suffix}` },
      notification: {
        type: "MESSAGE" as const,
        title: "New message",
        body: "Open the conversation to read it.",
        actionUrl: `/messages?conversation=conversation-${suffix}`,
        metadata: { conversationId: `conversation-${suffix}`, messageId: `message-${suffix}` },
      },
    };
  }

  function emailInput(key: string) {
    return {
      idempotencyKey: key,
      recipient: ` MEMBER-${suffix}@Example.Test `,
      recipientUserId: userIds[1]!,
      requestedByUserId: userIds[0]!,
      category: "SECURITY" as const,
      authorizationType: "EMAIL_VERIFICATION_TOKEN" as const,
      sourceId: `verification-${suffix}`,
      templateKey: "EMAIL_VERIFICATION" as const,
      templateVersion: 1 as const,
      templateData: { token: `verification-token-${suffix}` },
    };
  }

  it("rolls source state, event/notification, and encrypted jobs back as one unit", async () => {
    const notificationKey = `integration.rollback.notification:${suffix}`;
    const emailKey = `integration.rollback.email:${suffix}`;
    await expect(prisma.$transaction(async (tx) => {
      await tx.analyticsEvent.create({ data: { userId: userIds[0]!, type: "MESSAGE_SENT", metadata: { marker: suffix } } });
      await outbox.createNotificationWithEvent(tx, notificationInput(notificationKey));
      await outbox.queueEmail(tx, emailInput(emailKey), keyring);
      throw new Error("force rollback");
    })).rejects.toThrow("force rollback");

    expect(await prisma.analyticsEvent.count({ where: { userId: userIds[0]!, metadata: { path: ["marker"], equals: suffix } } })).toBe(0);
    expect(await prisma.engagementEvent.count({ where: { idempotencyKey: notificationKey } })).toBe(0);
    expect(await prisma.notification.count({ where: { idempotencyKey: notificationKey } })).toBe(0);
    expect(await prisma.emailJob.count({ where: { idempotencyKey: emailKey } })).toBe(0);
  });

  it("returns one immutable notification/event for concurrent exact retries and preserves read state", async () => {
    const key = `integration.concurrent.notification:${suffix}`;
    const run = () => prisma.$transaction((tx) => outbox.createNotificationWithEvent(tx, notificationInput(key)));
    const [first, second] = await Promise.all([run(), run()]);
    expect(first.event.id).toBe(second.event.id);
    expect(first.notification.id).toBe(second.notification.id);
    expect(await prisma.engagementEvent.count({ where: { idempotencyKey: key } })).toBe(1);
    expect(await prisma.notification.count({ where: { idempotencyKey: key } })).toBe(1);

    const readAt = new Date();
    await prisma.notification.update({ where: { id: first.notification.id }, data: { readAt } });
    await expect(run()).resolves.toMatchObject({ notification: { id: first.notification.id, readAt } });
    await expect(prisma.$transaction((tx) => outbox.createNotificationWithEvent(tx, {
      ...notificationInput(key),
      recipientId: userIds[2]!,
    }))).rejects.toBeInstanceOf(outbox.EngagementOutboxCollisionError);
    expect(await prisma.notification.findUniqueOrThrow({ where: { id: first.notification.id }, select: { readAt: true, body: true } })).toEqual({
      readAt,
      body: "Open the conversation to read it.",
    });
  });

  it("returns one encrypted job for concurrent replay, rejects collisions, and stores no plaintext", async () => {
    const key = `integration.concurrent.email:${suffix}`;
    const run = () => prisma.$transaction((tx) => outbox.queueEmail(tx, emailInput(key), keyring));
    const [first, second] = await Promise.all([run(), run()]);
    expect(first.id).toBe(second.id);
    expect(await prisma.emailJob.count({ where: { idempotencyKey: key } })).toBe(1);

    await expect(prisma.$transaction((tx) => outbox.queueEmail(tx, {
      ...emailInput(key),
      recipient: `different-${suffix}@example.test`,
    }, keyring))).rejects.toBeInstanceOf(outbox.EngagementOutboxCollisionError);

    const stored = await prisma.emailJob.findUniqueOrThrow({ where: { idempotencyKey: key } });
    const serialized = JSON.stringify(stored);
    expect(serialized).not.toContain(`member-${suffix}`.toLowerCase());
    expect(serialized).not.toContain(`MEMBER-${suffix}`);
    expect(serialized).not.toContain(`verification-token-${suffix}`);
    expect(stored.encryptedPayload).toBeInstanceOf(Uint8Array);
    expect(stored.nonce).toHaveLength(12);
    expect(stored.authTag).toHaveLength(16);
  });

  it("serializes concurrent reset and resend issuance so only one live token remains", async () => {
    await Promise.all([
      auth.createPasswordReset(userEmails[0]!),
      auth.createPasswordReset(userEmails[0]!),
    ]);
    expect(await prisma.verificationToken.count({
      where: { userId: userIds[0]!, type: "PASSWORD_RESET", usedAt: null },
    })).toBe(1);

    await Promise.all([
      auth.resendEmailVerification(userIds[3]!),
      auth.resendEmailVerification(userIds[3]!),
    ]);
    expect(await prisma.verificationToken.count({
      where: { userId: userIds[3]!, type: "EMAIL_VERIFICATION", usedAt: null },
    })).toBe(1);
  });
});
