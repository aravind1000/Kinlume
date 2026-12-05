import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import type { EmailMessage, EmailProvider, EmailSendOptions } from "@/server/providers/email";
import type { EmailQueueKeyring } from "@/server/services/email-queue-crypto";
import { queueEmail } from "@/server/services/engagement-outbox";
import { getNotificationPreferences, updateNotificationPreferences } from "@/server/services/notification-preference-service";
import { acquireWorkerLease, createWorkerHolderId } from "@/server/services/worker-lease";
import { emailWorkerUtcTimestamp, runEmailDeliveryWorker, toEmailWorkerJsonSummary, type EmailWorkerSummary } from "@/server/workers/email-delivery-worker";
import { executeEmailDeliveryCommand } from "../../scripts/deliver-email";

const databaseUrl = process.env.DATABASE_URL;
const guarded = (() => {
  if (!databaseUrl) return false;
  const parsed = new URL(databaseUrl);
  return parsed.pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
})();

class RecordingProvider implements EmailProvider {
  readonly name = "recording-test";
  readonly supportsIdempotentSend = true;
  readonly calls: Array<{ message: EmailMessage; options: EmailSendOptions }> = [];

  async send(message: EmailMessage, options: EmailSendOptions): Promise<{ messageId: string }> {
    this.calls.push({ message, options });
    return { messageId: `accepted-${this.calls.length}` };
  }
}

describe.skipIf(!guarded)("durable email delivery worker", () => {
  const prefix = `email-worker-test-${randomUUID()}`;
  const activeKeyring: EmailQueueKeyring = {
    activeKeyId: "test-active",
    keys: new Map([["test-active", Buffer.alloc(32, 7)]]),
  };
  let sequence = 0;

  function nextId(kind: string): string {
    sequence += 1;
    return `${prefix}-${kind}-${sequence}`;
  }

  async function createUser(options: { globallyUnsubscribed?: boolean; opportunityMode?: "IMMEDIATE" | "DAILY"; initializePreferences?: boolean } = {}) {
    const id = nextId("user");
    const user = await prisma.user.create({
      data: {
        id,
        email: `${sequence}.${prefix}@example.test`,
        referralCode: nextId("referral"),
        notificationPreferenceState: {
          create: {
            globalEmailUnsubscribedAt: options.globallyUnsubscribed ? new Date() : null,
            preferences: options.opportunityMode
              ? { create: [{ category: "OPPORTUNITIES", mode: options.opportunityMode }] }
              : undefined,
          },
        },
      },
    });
    if (options.initializePreferences !== false) await getNotificationPreferences(user.id, prisma);
    return user;
  }

  async function queueVerification(user: Awaited<ReturnType<typeof createUser>>, keyring = activeKeyring) {
    const token = await prisma.verificationToken.create({
      data: {
        id: nextId("token"),
        userId: user.id,
        type: "EMAIL_VERIFICATION",
        tokenHash: nextId("hash"),
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });
    return prisma.$transaction((tx) => queueEmail(tx, {
      idempotencyKey: nextId("verification-job"),
      recipient: user.email,
      recipientUserId: user.id,
      requestedByUserId: user.id,
      category: "SECURITY",
      authorizationType: "EMAIL_VERIFICATION_TOKEN",
      sourceId: token.id,
      templateKey: "EMAIL_VERIFICATION",
      templateVersion: 1,
      templateData: { token: "opaque-verification-token-value" },
    }, keyring));
  }

  beforeAll(async () => {
    // This worker consumes the shared disposable queue. Finish due jobs left
    // by earlier suites before measuring this suite's own dispatches. All
    // provider calls stay in memory, including any still-valid fixture mail.
    const summary = await runEmailDeliveryWorker({
      database: prisma,
      provider: new RecordingProvider(),
      workerName: nextId("preflight"),
      maxDispatches: 1_000,
    });
    expect(summary.state, JSON.stringify(toEmailWorkerJsonSummary(summary))).toBe("SUCCEEDED");
    expect(summary.continuationRequired).toBe(false);
  }, 30_000);

  afterEach(async () => {
    const jobs = await prisma.emailJob.findMany({ where: { idempotencyKey: { startsWith: prefix } }, select: { id: true } });
    const jobIds = jobs.map(({ id }) => id);
    if (jobIds.length > 0) {
      const dispatches = await prisma.emailDispatchItem.findMany({ where: { emailJobId: { in: jobIds } }, select: { dispatchId: true } });
      await prisma.emailDispatch.deleteMany({ where: { id: { in: [...new Set(dispatches.map(({ dispatchId }) => dispatchId))] } } });
      await prisma.emailJob.deleteMany({ where: { id: { in: jobIds } } });
    }
    await prisma.workerRun.deleteMany({ where: { name: { startsWith: prefix } } });
    await prisma.workerLease.deleteMany({ where: { name: { startsWith: prefix } } });
    await prisma.user.deleteMany({ where: { id: { startsWith: prefix } } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("freezes, sends, and terminally erases a one-job dispatch", async () => {
    const user = await createUser();
    const job = await queueVerification(user);
    const provider = new RecordingProvider();

    const summary = await runEmailDeliveryWorker({
      database: prisma,
      provider,
      keyring: activeKeyring,
      workerName: nextId("send"),
      maxDispatches: 4,
    });

    expect(summary.sent, JSON.stringify(toEmailWorkerJsonSummary(summary))).toBe(1);
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]?.message.to).toBe(user.email);
    expect(provider.calls[0]?.options.idempotencyKey).toMatch(/^nexd_[0-9a-f]{64}$/);
    const storedJob = await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } });
    const dispatch = await prisma.emailDispatch.findFirstOrThrow({ where: { items: { some: { emailJobId: job.id } } } });
    expect(storedJob).toMatchObject({ status: "SENT", encryptedPayload: null, nonce: null, authTag: null });
    expect(dispatch).toMatchObject({ status: "SENT", encryptedMessage: null, nonce: null, authTag: null, attemptCount: 1 });
  });

  it("continuously polls, sends mail queued after startup once, and releases its lease on shutdown", async () => {
    const user = await createUser();
    const provider = new RecordingProvider();
    const workerName = nextId("watch");
    const signalSource = new EventEmitter();
    const batches: EmailWorkerSummary[] = [];
    const output: string[] = [];
    const delays: number[] = [];
    let jobId: string | undefined;
    let disconnected = 0;

    const exitCode = await executeEmailDeliveryCommand(["--watch", "--limit=10", "--interval-ms=1000"], {
      runWorker: async (options) => {
        const batch = await runEmailDeliveryWorker({
          ...options, database: prisma, provider, keyring: activeKeyring, workerName,
        });
        batches.push(batch);
        return batch;
      },
      // The suite owns the shared Prisma client; afterAll closes it. Verify the
      // command's shutdown callback without disrupting later guarded fixtures.
      disconnect: async () => { disconnected += 1; },
      signalSource,
      writeLine: (line) => output.push(line),
      wait: async (milliseconds, signal) => {
        delays.push(milliseconds);
        expect(disconnected).toBe(0);
        expect(signal.aborted).toBe(false);
        if (delays.length === 1) {
          expect(provider.calls).toHaveLength(0);
          // Enqueue only after the first real database poll found no mail.
          jobId = (await queueVerification(user)).id;
        } else if (delays.length === 3) {
          // One additional empty poll proves a successful dispatch is not sent again.
          signalSource.emit("SIGTERM");
        }
      },
    });

    expect(exitCode).toBe(143);
    expect(disconnected).toBe(1);
    expect(delays).toEqual([1_000, 1_000, 1_000]);
    expect(batches.map(({ state, sent }) => ({ state, sent }))).toEqual([
      { state: "SUCCEEDED", sent: 0 },
      { state: "SUCCEEDED", sent: 1 },
      { state: "SUCCEEDED", sent: 0 },
    ]);
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]?.message.to).toBe(user.email);
    expect(jobId).toBeDefined();
    expect(await prisma.emailJob.findUniqueOrThrow({ where: { id: jobId! } })).toMatchObject({
      status: "SENT", encryptedPayload: null, nonce: null, authTag: null,
    });
    expect(await prisma.emailDispatch.findFirstOrThrow({ where: { items: { some: { emailJobId: jobId! } } } })).toMatchObject({
      status: "SENT", attemptCount: 1,
    });
    expect(await prisma.workerLease.findUniqueOrThrow({ where: { name: workerName } })).toMatchObject({
      holderId: null, heartbeatAt: null, expiresAt: null,
    });
    expect(signalSource.listenerCount("SIGINT") + signalSource.listenerCount("SIGTERM")).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toMatchObject({
      task: "email.delivery", watching: true, signal: "SIGTERM", exitCode: 143,
      summary: { state: "INTERRUPTED" },
    });
  });

  it.each(["UTC", "Asia/Calcutta", "America/Los_Angeles"])("compares and claims UTC queue timestamps independently of the database timezone %s", async (timezone) => {
    const instant = new Date("2026-09-30T21:31:00.000Z");
    const rows = await prisma.$transaction(async (tx) => {
      // Transaction-local only: never alter the database or pooled session configuration.
      await tx.$queryRaw`SELECT set_config('TimeZone', ${timezone}, true)`;
      return tx.$queryRaw<Array<{ futureDue: boolean; currentDue: boolean; claimedAt: Date; expiresAt: Date }>>(Prisma.sql`
        SELECT
          TIMESTAMP '2026-10-01 02:30:00' <= ${emailWorkerUtcTimestamp(instant)} AS "futureDue",
          TIMESTAMP '2026-09-30 21:31:00' <= ${emailWorkerUtcTimestamp(instant)} AS "currentDue",
          ${emailWorkerUtcTimestamp(instant)} AS "claimedAt",
          ${emailWorkerUtcTimestamp(instant)} + INTERVAL '45 seconds' AS "expiresAt"
      `);
    });
    expect(rows).toEqual([{ futureDue: false, currentDue: true, claimedAt: instant, expiresAt: new Date(instant.getTime() + 45_000) }]);
  });

  it("rechecks global unsubscribe at delivery time without invoking the provider", async () => {
    const recipient = await createUser({ globallyUnsubscribed: true, opportunityMode: "IMMEDIATE" });
    const creator = await createUser();
    const opportunity = await prisma.opportunity.create({
      data: {
        id: nextId("opportunity"),
        creatorId: creator.id,
        type: "PROJECT",
        title: "Test opportunity",
        slug: nextId("opportunity-slug"),
        description: "A guarded integration fixture",
      },
    });
    const job = await prisma.$transaction((tx) => queueEmail(tx, {
      idempotencyKey: nextId("opportunity-job"),
      recipient: recipient.email,
      recipientUserId: recipient.id,
      requestedByUserId: creator.id,
      category: "OPPORTUNITIES",
      authorizationType: "OPPORTUNITY",
      sourceId: opportunity.id,
      templateKey: "OPPORTUNITY_MATCH",
      templateVersion: 1,
      templateData: { opportunityId: opportunity.id, opportunityTitle: opportunity.title },
    }, activeKeyring));
    const provider = new RecordingProvider();

    const summary = await runEmailDeliveryWorker({ database: prisma, provider, keyring: activeKeyring, workerName: nextId("optout") });

    expect(summary.suppressed).toBe(1);
    expect(provider.calls).toHaveLength(0);
    expect(await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "SUPPRESSED", encryptedPayload: null });
  });

  it.each([true, false])("defers daily email to profile-local 08:00 without churn (preferences initialized: %s)", async (initializePreferences) => {
    const recipient = await createUser({ opportunityMode: "DAILY", initializePreferences });
    await prisma.profile.create({ data: { userId: recipient.id, firstName: "Digest", lastName: "Member", timezone: "Asia/Kolkata" } });
    const creator = await createUser();
    const opportunity = await prisma.opportunity.create({
      data: {
        id: nextId("daily-opportunity"), creatorId: creator.id, type: "PROJECT",
        title: "Daily digest opportunity", slug: nextId("daily-opportunity-slug"), description: "Digest scheduling fixture",
      },
    });
    const job = await prisma.$transaction((tx) => queueEmail(tx, {
      idempotencyKey: nextId("daily-opportunity-job"), recipient: recipient.email,
      recipientUserId: recipient.id, requestedByUserId: creator.id, category: "OPPORTUNITIES",
      authorizationType: "OPPORTUNITY", sourceId: opportunity.id, templateKey: "OPPORTUNITY_MATCH",
      templateVersion: 1, templateData: { opportunityId: opportunity.id, opportunityTitle: opportunity.title },
    }, activeKeyring));
    const before = await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } });
    const provider = new RecordingProvider();

    const summary = await runEmailDeliveryWorker({ database: prisma, provider, keyring: activeKeyring, workerName: nextId("daily-defer"), maxDispatches: 1 });

    if (initializePreferences) expect(summary.deferred).toBe(1);
    else {
      // Lazy migration can advance the preference revision after the worker's
      // clock snapshot, causing one bounded recheck of the scheduled job.
      expect(summary.deferred).toBeGreaterThanOrEqual(1);
      expect(summary.deferred).toBeLessThanOrEqual(2);
    }
    expect(summary.continuationRequired).toBe(false);
    expect(provider.calls).toHaveLength(0);
    const deferred = await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(deferred.status).toBe("QUEUED");
    expect(deferred.availableAt.getTime()).toBeGreaterThan(before.availableAt.getTime());
    expect(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(deferred.availableAt)).toBe("08:00");
    const rechecked = await runEmailDeliveryWorker({ database: prisma, provider, keyring: activeKeyring, workerName: nextId("daily-recheck"), maxDispatches: 1 });
    expect(rechecked).toMatchObject({ sent: 0, deferred: 0, continuationRequired: false });
    expect(provider.calls).toHaveLength(0);

    const current = await getNotificationPreferences(recipient.id, prisma);
    await updateNotificationPreferences(recipient.id, {
      revision: current.revision,
      categories: [{ category: "OPPORTUNITIES", mode: "IMMEDIATE" }],
    }, prisma);
    const resumed = await runEmailDeliveryWorker({ database: prisma, provider, keyring: activeKeyring, workerName: nextId("daily-resume"), maxDispatches: 1 });
    expect(resumed.sent).toBe(1);
    expect(provider.calls).toHaveLength(1);
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("SENT");
  });

  it("adds category and global fragment unsubscribe links only to optional email", async () => {
    const recipient = await createUser({ opportunityMode: "IMMEDIATE" });
    const creator = await createUser();
    const opportunity = await prisma.opportunity.create({
      data: {
        id: nextId("linked-opportunity"), creatorId: creator.id, type: "PROJECT",
        title: "Linked opportunity", slug: nextId("linked-opportunity-slug"), description: "Unsubscribe link fixture",
      },
    });
    await prisma.$transaction((tx) => queueEmail(tx, {
      idempotencyKey: nextId("linked-opportunity-job"), recipient: recipient.email,
      recipientUserId: recipient.id, requestedByUserId: creator.id, category: "OPPORTUNITIES",
      authorizationType: "OPPORTUNITY", sourceId: opportunity.id, templateKey: "OPPORTUNITY_MATCH",
      templateVersion: 1, templateData: { opportunityId: opportunity.id, opportunityTitle: opportunity.title },
    }, activeKeyring));
    const provider = new RecordingProvider();

    const summary = await runEmailDeliveryWorker({ database: prisma, provider, keyring: activeKeyring, workerName: nextId("unsubscribe-links"), maxDispatches: 1 });

    expect(summary.sent).toBe(1);
    const message = provider.calls[0]?.message;
    expect(message?.text.match(/\/notifications\/unsubscribe#token=/g)).toHaveLength(2);
    expect(message?.text).not.toContain("/notifications/unsubscribe?token=");
    expect(message?.html?.match(/\/notifications\/unsubscribe#token=/g)).toHaveLength(2);
  });

  it("supersedes a frozen optional email when its unsubscribe revision is no longer current", async () => {
    const recipient = await createUser({ opportunityMode: "IMMEDIATE" });
    const creator = await createUser();
    const opportunity = await prisma.opportunity.create({
      data: {
        id: nextId("revision-opportunity"), creatorId: creator.id, type: "PROJECT",
        title: "Revision-bound opportunity", slug: nextId("revision-opportunity-slug"), description: "Revision fixture",
      },
    });
    const job = await prisma.$transaction((tx) => queueEmail(tx, {
      idempotencyKey: nextId("revision-opportunity-job"), recipient: recipient.email,
      recipientUserId: recipient.id, requestedByUserId: creator.id, category: "OPPORTUNITIES",
      authorizationType: "OPPORTUNITY", sourceId: opportunity.id, templateKey: "OPPORTUNITY_MATCH",
      templateVersion: 1, templateData: { opportunityId: opportunity.id, opportunityTitle: opportunity.title },
    }, activeKeyring));
    const provider = new RecordingProvider();
    const baseSend = provider.send.bind(provider);
    let failFirst = true;
    provider.send = async (message, options) => {
      if (failFirst) {
        failFirst = false;
        provider.calls.push({ message, options });
        throw new Error("transient test failure");
      }
      return baseSend(message, options);
    };

    const first = await runEmailDeliveryWorker({
      database: prisma, provider, keyring: activeKeyring, workerName: nextId("revision-first"), maxDispatches: 1,
    });
    expect(first.retried).toBe(1);
    expect(provider.calls).toHaveLength(1);

    const preferences = await getNotificationPreferences(recipient.id, prisma);
    await updateNotificationPreferences(recipient.id, {
      revision: preferences.revision,
      categories: [{ category: "CIRCLES", mode: "DAILY" }],
    }, prisma);
    await prisma.emailDispatch.updateMany({
      where: { items: { some: { emailJobId: job.id } }, status: "PENDING" },
      data: { nextAttemptAt: new Date(0) },
    });

    const second = await runEmailDeliveryWorker({
      database: prisma, provider, keyring: activeKeyring, workerName: nextId("revision-second"), maxDispatches: 1,
    });
    expect(second.superseded).toBe(1);
    expect(provider.calls).toHaveLength(1);
    expect(await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "SUPERSEDED" });
  });

  it("isolates an unknown encryption key and continues to the next job", async () => {
    const user = await createUser();
    const retiredOnly: EmailQueueKeyring = {
      activeKeyId: "retired-missing",
      keys: new Map([["retired-missing", Buffer.alloc(32, 9)]]),
    };
    const corruptForThisWorker = await queueVerification(user, retiredOnly);
    const valid = await queueVerification(user, activeKeyring);
    const provider = new RecordingProvider();

    const summary = await runEmailDeliveryWorker({ database: prisma, provider, keyring: activeKeyring, workerName: nextId("key-isolation") });

    expect(summary).toMatchObject({ sent: 1, deadLettered: 1 });
    expect(provider.calls).toHaveLength(1);
    expect(await prisma.emailJob.findUniqueOrThrow({ where: { id: corruptForThisWorker.id } })).toMatchObject({ status: "DEAD_LETTER" });
    expect(await prisma.emailJob.findUniqueOrThrow({ where: { id: valid.id } })).toMatchObject({ status: "SENT" });
  });

  it("rejects dispatch members added after the creating transaction commits", async () => {
    const user = await createUser();
    const first = await queueVerification(user);
    const second = await queueVerification(user);
    const dispatchId = nextId("frozen-dispatch");
    const digest = createHash("sha256").update(`${first.id}:${first.inputDigest}`, "utf8").digest("hex");
    await prisma.$transaction(async (tx) => {
      await tx.emailDispatch.create({ data: {
        id: dispatchId,
        recipientUserId: user.id,
        category: "SECURITY",
        deliveryMode: "IMMEDIATE",
        templateKey: "EMAIL_VERIFICATION",
        templateVersion: 1,
        providerIdempotencyKey: nextId("provider-key"),
        membershipDigest: digest,
        memberCount: 1,
        cryptoVersion: 1,
        encryptionKeyId: activeKeyring.activeKeyId,
        encryptedMessage: Buffer.from([1]),
        nonce: Buffer.alloc(12, 1),
        authTag: Buffer.alloc(16, 1),
      } });
      await tx.emailDispatchItem.create({ data: { dispatchId, emailJobId: first.id, ordinal: 1 } });
      await tx.emailDispatch.update({ where: { id: dispatchId }, data: { membershipSealedAt: new Date() } });
    });

    // A later parent update creates a new PostgreSQL tuple version. It must not
    // reopen membership as the superseded xmin guard did.
    await prisma.emailDispatch.update({ where: { id: dispatchId }, data: { attemptCount: { increment: 1 } } });
    await expect(prisma.emailDispatch.update({
      where: { id: dispatchId },
      data: { membershipDigest: "f".repeat(64) },
    })).rejects.toThrow(/sealed delivery contract is immutable/i);

    await expect(prisma.emailDispatchItem.create({
      data: { dispatchId, emailJobId: second.id, ordinal: 2 },
    })).rejects.toThrow(/EmailDispatchItem rows are immutable/i);
    expect(await prisma.emailDispatchItem.count({ where: { dispatchId } })).toBe(1);
  });

  it("rejects an unsealed dispatch when its creating transaction commits", async () => {
    const user = await createUser();
    const dispatchId = nextId("unsealed-dispatch");

    await expect(prisma.$transaction((tx) => tx.emailDispatch.create({ data: {
      id: dispatchId,
      recipientUserId: user.id,
      category: "SECURITY",
      deliveryMode: "IMMEDIATE",
      templateKey: "EMAIL_VERIFICATION",
      templateVersion: 1,
      providerIdempotencyKey: nextId("unsealed-provider-key"),
      membershipDigest: "0".repeat(64),
      memberCount: 1,
      cryptoVersion: 1,
      encryptionKeyId: activeKeyring.activeKeyId,
      encryptedMessage: Buffer.from([1]),
      nonce: Buffer.alloc(12, 1),
      authTag: Buffer.alloc(16, 1),
    } }))).rejects.toThrow(/membership must be sealed before commit/i);

    expect(await prisma.emailDispatch.findUnique({ where: { id: dispatchId } })).toBeNull();
  });

  it("replays an accepted dispatch with the exact provider idempotency key after lease-loss finalization", async () => {
    const user = await createUser();
    const job = await queueVerification(user);
    const provider = new RecordingProvider();
    const firstWorkerName = nextId("replay");

    const first = await runEmailDeliveryWorker({
      database: prisma,
      provider,
      keyring: activeKeyring,
      workerName: firstWorkerName,
      leaseTtlMs: 2_000,
      claimTtlMs: 25,
      maxDispatches: 1,
      hooks: {
        afterProviderAccepted: async ({ lease }) => {
          await prisma.$executeRaw(Prisma.sql`
            UPDATE "WorkerLease"
            SET "expiresAt" = clock_timestamp() - INTERVAL '1 millisecond'
            WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId} AND "fencingToken" = ${lease.fencingToken}
          `);
          await acquireWorkerLease(lease.name, createWorkerHolderId(), 5_000);
        },
      },
    });
    expect(first.sent).toBe(0);
    expect(provider.calls).toHaveLength(1);
    const initialProviderKey = provider.calls[0]?.options.idempotencyKey;
    await prisma.$queryRaw(Prisma.sql`SELECT 1::int AS "slept" FROM pg_sleep(0.060)`);
    await prisma.emailDispatch.updateMany({
      where: { items: { some: { emailJobId: job.id } }, status: "PENDING" },
      data: { attemptCount: 8 },
    });
    await prisma.workerLease.updateMany({ where: { name: firstWorkerName }, data: { holderId: null, heartbeatAt: null, expiresAt: null } });

    const second = await runEmailDeliveryWorker({
      database: prisma,
      provider,
      keyring: activeKeyring,
      workerName: firstWorkerName,
      maxDispatches: 1,
    });

    expect(second.sent).toBe(1);
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1]?.options.idempotencyKey).toBe(initialProviderKey);
    expect(await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "SENT" });
    expect(await prisma.emailDispatch.findFirstOrThrow({ where: { items: { some: { emailJobId: job.id } } } })).toMatchObject({ status: "SENT", attemptCount: 8 });
  });
});
