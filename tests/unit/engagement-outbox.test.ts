import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import {
  EngagementOutboxCollisionError,
  appendEngagementEvent,
  createNotificationWithEvent,
  queueEmail,
} from "@/server/services/engagement-outbox";
import {
  EMAIL_QUEUE_CRYPTO_VERSION,
  decryptEmailQueuePayload,
  type EmailQueueKeyring,
} from "@/server/services/email-queue-crypto";

const occurredAt = new Date("2026-09-30T10:00:00.000Z");
const expiresAt = new Date("2026-10-30T10:00:00.000Z");
const emailKeyring: EmailQueueKeyring = {
  activeKeyId: "test-active",
  keys: new Map([["test-active", Buffer.alloc(32, 7)]]),
};

const emailInput = {
  idempotencyKey: "email.verification:verification-token-1",
  recipient: "  MEMBER@Example.Test ",
  recipientUserId: "user-2",
  requestedByUserId: "user-2",
  category: "SECURITY" as const,
  authorizationType: "EMAIL_VERIFICATION_TOKEN" as const,
  sourceId: "verification-token-1",
  templateKey: "EMAIL_VERIFICATION" as const,
  templateVersion: 1 as const,
  templateData: { token: "verification-token-value-123456789" },
};

const eventInput = {
  idempotencyKey: "message.created:message-1:user-2",
  recipientId: "user-2",
  actorId: "user-1",
  type: "MESSAGE_CREATED" as const,
  sourceType: "MESSAGE" as const,
  sourceId: "message-1",
  payload: { conversationId: "conversation-1", messageId: "message-1" },
  occurredAt,
  expiresAt,
};

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    sequence: 7n,
    id: "event-1",
    ...eventInput,
    eventType: eventInput.type,
    ...overrides,
  };
}

function transaction(overrides: Record<string, unknown> = {}): Prisma.TransactionClient {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ locked: true }]),
    engagementEvent: {
      upsert: vi.fn().mockResolvedValue(eventRow()),
    },
    notification: {
      upsert: vi.fn().mockResolvedValue({
        id: "notification-1",
        userId: "user-2",
        actorId: "user-1",
        type: "MESSAGE",
        title: "New message",
        body: "Open your conversation to read it.",
        actionUrl: "/messages/conversation-1",
        metadata: { conversationId: "conversation-1", messageId: "message-1" },
        idempotencyKey: eventInput.idempotencyKey,
        readAt: null,
        createdAt: occurredAt,
      }),
    },
    ...overrides,
  } as unknown as Prisma.TransactionClient;
}

function persistedEmailJob(create: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    ...create,
    status: "QUEUED",
    availableAt: occurredAt,
    terminalAt: null,
    sensitiveDataExpiresAt: null,
    createdAt: occurredAt,
    updatedAt: occurredAt,
    ...overrides,
  };
}

describe("durable engagement outbox", () => {
  it("atomically appends a strict recipient event and returns its cursor", async () => {
    const tx = transaction();

    await expect(appendEngagementEvent(tx, eventInput)).resolves.toEqual({
      sequence: 7n,
      id: "event-1",
    });

    expect(tx.engagementEvent.upsert).toHaveBeenCalledWith({
      where: { idempotencyKey: eventInput.idempotencyKey },
      update: {},
      create: expect.objectContaining({
        idempotencyKey: eventInput.idempotencyKey,
        recipientId: "user-2",
        actorId: "user-1",
        eventType: "MESSAGE_CREATED",
        sourceType: "MESSAGE",
        sourceId: "message-1",
        payload: eventInput.payload,
        occurredAt,
        expiresAt,
      }),
    });
  });

  it("rejects payload fields that are not on the privacy allowlist before writing", async () => {
    const tx = transaction();

    await expect(appendEngagementEvent(tx, {
      ...eventInput,
      payload: {
        ...eventInput.payload,
        messageBody: "private message text",
        peerEmail: "private@example.test",
      },
    } as typeof eventInput)).rejects.toThrow(/engagement event payload/i);

    expect(tx.engagementEvent.upsert).not.toHaveBeenCalled();
  });

  it("accepts only an actor-free empty-payload history-cleared event", async () => {
    const input = {
      ...eventInput, idempotencyKey: "conversation.history-cleared:receipt", type: "CONVERSATION_HISTORY_CLEARED" as const,
      sourceType: "CONVERSATION" as const, sourceId: "conversation-1", actorId: null, payload: {},
    };
    const tx = transaction({ engagementEvent: { upsert: vi.fn().mockResolvedValue(eventRow({ ...input, eventType: input.type })) } });
    await expect(appendEngagementEvent(tx, input)).resolves.toEqual({ sequence: 7n, id: "event-1" });
    await expect(appendEngagementEvent(tx, { ...input, actorId: "member" })).rejects.toThrow(/must not expose an actor/);
    await expect(appendEngagementEvent(tx, { ...input, payload: { peerId: "peer" } })).rejects.toThrow(/engagement event payload/i);
  });

  it("rejects event/source combinations outside the domain allowlist", async () => {
    const tx = transaction();

    await expect(appendEngagementEvent(tx, {
      ...eventInput,
      sourceType: "OPPORTUNITY",
    })).rejects.toThrow(/engagement event source/i);

    expect(tx.engagementEvent.upsert).not.toHaveBeenCalled();
  });

  it("uses a conversation source for redacted pre-reveal message invalidations", async () => {
    const tx = transaction({
      engagementEvent: {
        upsert: vi.fn().mockImplementation(async ({ create }) => eventRow({
          ...create,
          type: create.eventType,
        })),
      },
    });

    await expect(appendEngagementEvent(tx, {
      ...eventInput,
      type: "ANONYMOUS_MESSAGE_CREATED",
      sourceType: "CONVERSATION",
      sourceId: "conversation-1",
      payload: {},
    })).resolves.toMatchObject({ id: "event-1" });
  });

  it("enforces the database idempotency-key length before writing", async () => {
    const tx = transaction();

    await expect(appendEngagementEvent(tx, {
      ...eventInput,
      idempotencyKey: "x".repeat(256),
    })).rejects.toThrow(/engagement event input/i);

    expect(tx.engagementEvent.upsert).not.toHaveBeenCalled();
  });

  it("returns an exact replay and rejects an idempotency-key collision", async () => {
    await expect(appendEngagementEvent(transaction(), eventInput)).resolves.toEqual({ sequence: 7n, id: "event-1" });

    const collisionTx = transaction({
      engagementEvent: {
        upsert: vi.fn().mockResolvedValue(eventRow({ recipientId: "different-user" })),
      },
    });
    await expect(appendEngagementEvent(collisionTx, eventInput)).rejects.toBeInstanceOf(EngagementOutboxCollisionError);
  });

  it("creates a notification and event under one domain key without rewriting a read replay", async () => {
    const readAt = new Date("2026-09-30T10:02:00.000Z");
    const tx = transaction({
      notification: {
        upsert: vi.fn().mockResolvedValue({
          id: "notification-1",
          userId: "user-2",
          actorId: "user-1",
          type: "MESSAGE",
          title: "New message",
          body: "Open your conversation to read it.",
          actionUrl: "/messages/conversation-1",
          metadata: { conversationId: "conversation-1", messageId: "message-1" },
          idempotencyKey: eventInput.idempotencyKey,
          readAt,
          createdAt: occurredAt,
        }),
      },
    });

    const result = await createNotificationWithEvent(tx, {
      ...eventInput,
      notification: {
        type: "MESSAGE",
        title: "New message",
        body: "Open your conversation to read it.",
        actionUrl: "/messages/conversation-1",
        metadata: { conversationId: "conversation-1", messageId: "message-1" },
      },
    });

    expect(result.notification.readAt).toEqual(readAt);
    expect(tx.notification.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: eventInput.idempotencyKey },
      update: {},
    }));
  });

  it("preallocates the job UUID, normalizes the recipient, and encrypts only recipient plus typed template data", async () => {
    let create: Record<string, unknown> | undefined;
    const emailJobUpsert = vi.fn().mockImplementation(async (args: { create: Record<string, unknown> }) => {
      create = args.create;
      return persistedEmailJob(args.create);
    });
    const tx = transaction({ emailJob: { upsert: emailJobUpsert } });

    const result = await queueEmail(tx, emailInput, emailKeyring);

    expect(result.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(emailJobUpsert).toHaveBeenCalledWith({
      where: { idempotencyKey: emailInput.idempotencyKey },
      update: {},
      create: expect.objectContaining({
        id: result.id,
        idempotencyKey: emailInput.idempotencyKey,
        inputDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        recipientUserId: "user-2",
        requestedByUserId: "user-2",
        category: "SECURITY",
        authorizationType: "EMAIL_VERIFICATION_TOKEN",
        sourceId: "verification-token-1",
        templateKey: "EMAIL_VERIFICATION",
        templateVersion: 1,
        cryptoVersion: EMAIL_QUEUE_CRYPTO_VERSION,
        encryptionKeyId: "test-active",
        encryptedPayload: expect.any(Uint8Array),
        nonce: expect.any(Uint8Array),
        authTag: expect.any(Uint8Array),
      }),
    });

    const stored = create as {
      id: string;
      idempotencyKey: string;
      templateKey: string;
      templateVersion: number;
      cryptoVersion: number;
      encryptionKeyId: string;
      encryptedPayload: Uint8Array;
      nonce: Uint8Array;
      authTag: Uint8Array;
    };
    expect(decryptEmailQueuePayload(emailKeyring, {
      purpose: "job-payload",
      recordId: stored.id,
      idempotencyKey: stored.idempotencyKey,
      templateKey: stored.templateKey,
      templateVersion: stored.templateVersion,
      cryptoVersion: stored.cryptoVersion,
    }, {
      cryptoVersion: stored.cryptoVersion,
      keyId: stored.encryptionKeyId,
      ciphertext: Buffer.from(stored.encryptedPayload),
      nonce: Buffer.from(stored.nonce),
      authTag: Buffer.from(stored.authTag),
    })).toEqual({
      recipient: "member@example.test",
      templateData: emailInput.templateData,
    });

    const serializedColumns = JSON.stringify(create);
    expect(serializedColumns).not.toContain("MEMBER@Example.Test");
    expect(serializedColumns).not.toContain("member@example.test");
    expect(serializedColumns).not.toContain(emailInput.templateData.token);
    expect(Object.keys(create ?? {})).not.toEqual(expect.arrayContaining([
      "email", "recipientEmail", "token", "subject", "html", "text", "templateData",
    ]));
  });

  it("rejects unknown or template-incompatible authorization and rendered email fields before writing", async () => {
    const tx = transaction({ emailJob: { upsert: vi.fn() } });

    await expect(queueEmail(tx, {
      ...emailInput,
      authorizationType: "CONNECTION" as "EMAIL_VERIFICATION_TOKEN",
    }, emailKeyring)).rejects.toThrow(/email job input/i);
    await expect(queueEmail(tx, {
      ...emailInput,
      authorizationType: "UNRECOGNIZED" as "EMAIL_VERIFICATION_TOKEN",
    }, emailKeyring)).rejects.toThrow(/email job input/i);
    await expect(queueEmail(tx, {
      ...emailInput,
      category: "CIRCLES",
    }, emailKeyring)).rejects.toThrow(/email job input/i);
    await expect(queueEmail(tx, {
      ...emailInput,
      subject: "Rendered content must never enter the queue",
    } as typeof emailInput, emailKeyring)).rejects.toThrow(/email job input/i);

    expect(tx.emailJob.upsert).not.toHaveBeenCalled();
  });

  it("returns a terminal exact replay and detects every immutable-input collision after ciphertext erasure", async () => {
    let stored: Record<string, unknown> | undefined;
    const createTx = transaction({
      emailJob: {
        upsert: vi.fn().mockImplementation(async (args: { create: Record<string, unknown> }) => {
          stored = persistedEmailJob(args.create, {
            encryptedPayload: null,
            nonce: null,
            authTag: null,
            status: "SENT",
            terminalAt: occurredAt,
          });
          return stored;
        }),
      },
    });
    const first = await queueEmail(createTx, emailInput, emailKeyring);
    const replayTx = transaction({ emailJob: { upsert: vi.fn().mockImplementation(async () => stored) } });

    await expect(queueEmail(replayTx, emailInput, emailKeyring)).resolves.toEqual(first);

    const collisions = [
      { ...emailInput, recipient: "another@example.test" },
      { ...emailInput, recipientUserId: "user-3" },
      { ...emailInput, requestedByUserId: "user-3" },
      { ...emailInput, sourceId: "verification-token-2" },
      { ...emailInput, templateData: { token: "different-token-value-123456789" } },
    ];
    for (const collision of collisions) {
      await expect(queueEmail(replayTx, collision, emailKeyring)).rejects.toBeInstanceOf(EngagementOutboxCollisionError);
    }
  });
});
