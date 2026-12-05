import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import { createEventStreamCursor } from "@/server/services/event-stream-cursor";
import {
  EVENT_STREAM_SCOPE,
  authorizeEngagementEvents,
  createProductionEventStreamDependencies,
  openEventStreamConnection,
  type EventStreamRow,
} from "@/server/services/event-stream-service";
import { acquireStreamLease, releaseStreamLease } from "@/server/services/stream-lease";

const databaseUrl = process.env.DATABASE_URL;
const guarded = (() => {
  if (!databaseUrl) return false;
  const parsed = new URL(databaseUrl);
  return parsed.pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
})();

describe.skipIf(!guarded)("authorized durable engagement stream", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  const marker = `stream-${randomUUID()}`;
  const userIds: string[] = [];
  let firstUserId = "";
  let secondUserId = "";
  let sessionId = "";

  function streamRow(input: Omit<EventStreamRow, "payload" | "occurredAt">): EventStreamRow {
    return { ...input, payload: {}, occurredAt: new Date() };
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    const documents = await prisma.legalDocumentVersion.findMany({
      where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) },
      select: { id: true },
    });
    if (documents.length !== 2) throw new Error("Event stream integration tests require the current legal catalog");
    const acceptedAt = new Date();
    for (let index = 0; index < 2; index += 1) {
      const user = await prisma.user.create({
        data: {
          id: `${marker}-user-${index}`,
          email: `${marker}-${index}@example.test`,
          referralCode: `${marker}-ref-${index}`,
          emailVerifiedAt: acceptedAt,
          adultEligibilityConfirmedAt: acceptedAt,
          onboardingCompleted: true,
          legalAcceptances: {
            create: documents.map(({ id: documentVersionId }) => ({
              documentVersionId,
              acceptedAt,
              evidenceFormatVersion: 1,
              evidenceKeyVersion: 1,
              ipHash: "a".repeat(64),
              userAgentHash: "b".repeat(64),
            })),
          },
        },
      });
      userIds.push(user.id);
    }
    [firstUserId, secondUserId] = userIds as [string, string];
    const session = await prisma.session.create({
      data: {
        id: `${marker}-session`,
        sessionToken: `${marker}-token`,
        userId: firstUserId,
        expires: new Date(Date.now() + 60 * 60_000),
      },
    });
    sessionId = session.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.streamLease.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.contentRestriction.deleteMany({ where: { subjectId: { startsWith: marker } } });
    await prisma.moderationAction.deleteMany({ where: { id: { startsWith: marker } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("delivers a post-open commit across repository instances and closes after persisted session revocation", async () => {
    const firstInstance = createProductionEventStreamDependencies(prisma);
    const secondInstance = createProductionEventStreamDependencies(prisma);
    const liveConnectionId = randomUUID();
    const stream = await openEventStreamConnection({
      connectionId: liveConnectionId,
      userId: firstUserId,
      sessionId,
      ipKey: "c".repeat(64),
      scope: EVENT_STREAM_SCOPE,
    }, firstInstance);
    expect(stream.initialFrames[0]).toMatchObject({ event: "reset", data: '{"reason":"INITIAL"}' });

    const request = await prisma.connectionRequest.create({
      data: {
        id: `${marker}-request-live`,
        senderId: secondUserId,
        receiverId: firstUserId,
        relationshipType: "COLLABORATION",
        reason: "Guarded stream integration",
      },
    });
    await prisma.engagementEvent.create({
      data: {
        id: `${marker}-event-live`,
        idempotencyKey: `${marker}:event:live`,
        recipientId: firstUserId,
        actorId: secondUserId,
        eventType: "CONNECTION_REQUESTED",
        sourceType: "CONNECTION_REQUEST",
        sourceId: request.id,
        payload: { requestId: request.id },
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });

    expect(await stream.poll()).toEqual([
      expect.objectContaining({ event: "connections.changed", data: JSON.stringify({ id: `${marker}-event-live` }) }),
    ]);
    expect(secondInstance).not.toBe(firstInstance);

    await prisma.session.delete({ where: { id: sessionId } });
    expect(await stream.poll()).toEqual([expect.objectContaining({ event: "close", data: "{}" })]);
    expect(await prisma.streamLease.count({ where: { connectionId: liveConnectionId } })).toBe(0);

    const replacement = await prisma.session.create({
      data: {
        id: `${marker}-session-replacement`,
        sessionToken: `${marker}-token-replacement`,
        userId: firstUserId,
        expires: new Date(Date.now() + 60 * 60_000),
      },
    });
    sessionId = replacement.id;
  });

  it("serializes concurrent acquisitions so a shared user limit cannot be exceeded", async () => {
    const base = {
      userId: firstUserId,
      sessionId,
      ipKey: "d".repeat(64),
      scope: EVENT_STREAM_SCOPE,
      ttlMs: 30_000,
      maxPerUser: 1,
      maxPerIp: 5,
    };
    const ids = [randomUUID(), randomUUID()];
    const results = await Promise.allSettled(ids.map((connectionId) => acquireStreamLease({ ...base, connectionId }, prisma as never)));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
    await Promise.all(ids.map((connectionId) => releaseStreamLease({ connectionId, userId: firstUserId, sessionId }, prisma as never)));
  });

  it("uses the deleted-through watermark and resets a retention-stale cursor to current high-water", async () => {
    const event = await prisma.engagementEvent.create({
      data: {
        id: `${marker}-event-retention`,
        idempotencyKey: `${marker}:event:retention`,
        recipientId: firstUserId,
        actorId: secondUserId,
        eventType: "CONNECTION_REQUESTED",
        sourceType: "CONNECTION_REQUEST",
        sourceId: `${marker}-request-live`,
        payload: { requestId: `${marker}-request-live` },
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });
    const issuedAt = new Date();
    const stale = await createEventStreamCursor({
      userId: firstUserId,
      scope: EVENT_STREAM_SCOPE,
      sequence: event.sequence - 1n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });
    await prisma.engagementEvent.delete({ where: { sequence: event.sequence } });
    expect(await prisma.engagementStreamState.findUniqueOrThrow({ where: { recipientId: firstUserId } }))
      .toMatchObject({ deletedThroughSequence: event.sequence });

    const stream = await openEventStreamConnection({
      connectionId: randomUUID(),
      userId: firstUserId,
      sessionId,
      ipKey: "e".repeat(64),
      scope: EVENT_STREAM_SCOPE,
      cursorToken: stale,
    }, createProductionEventStreamDependencies(prisma));
    expect(stream.initialFrames).toEqual([expect.objectContaining({ event: "reset", data: '{"reason":"RETENTION"}' })]);
    await stream.close();
  });

  it("filters a queued peer message after a block is committed", async () => {
    const conversation = await prisma.conversation.create({
      data: {
        id: `${marker}-conversation-block`,
        kind: "DIRECT",
        participants: { create: [{ userId: firstUserId }, { userId: secondUserId }] },
      },
    });
    const message = await prisma.message.create({
      data: {
        id: `${marker}-message-block`,
        conversationId: conversation.id,
        senderId: secondUserId,
        body: "not projected",
        sanitizedBody: "not projected",
      },
    });
    const candidate = streamRow({
      sequence: 1n,
      id: `${marker}-candidate-message`,
      eventType: "MESSAGE_CREATED",
      sourceType: "MESSAGE",
      sourceId: message.id,
      actorId: secondUserId,
    });
    expect(await authorizeEngagementEvents(firstUserId, [candidate], prisma)).toEqual(new Set([candidate.id]));
    const removal = await prisma.moderationAction.create({ data: {
      id: `${marker}-message-removal`,
      type: "REMOVE_CONTENT",
      subjectType: "MESSAGE",
      subjectId: message.id,
      reason: "Guarded projection regression",
    } });
    await prisma.contentRestriction.create({ data: {
      subjectType: "MESSAGE",
      subjectId: message.id,
      removalActionId: removal.id,
    } });
    expect(await authorizeEngagementEvents(firstUserId, [candidate], prisma)).toEqual(new Set());
    await prisma.contentRestriction.deleteMany({ where: { removalActionId: removal.id } });
    await prisma.moderationAction.delete({ where: { id: removal.id } });
    expect(await authorizeEngagementEvents(firstUserId, [candidate], prisma)).toEqual(new Set([candidate.id]));
    await prisma.block.create({ data: { blockerId: firstUserId, blockedId: secondUserId } });
    expect(await authorizeEngagementEvents(firstUserId, [candidate], prisma)).toEqual(new Set());
    await prisma.block.deleteMany({ where: { blockerId: firstUserId, blockedId: secondUserId } });
  });

  it("filters old message invalidations only for the member who deleted history", async () => {
    const cutoff = new Date("2026-09-30T10:00:00Z");
    const conversation = await prisma.conversation.create({ data: {
      id: `${marker}-conversation-cleared`,
      kind: "DIRECT",
      participants: { create: [{ userId: firstUserId, historyClearedAt: cutoff }, { userId: secondUserId }] },
    } });
    const older = await prisma.message.create({ data: {
      id: `${marker}-message-cleared`, conversationId: conversation.id, senderId: secondUserId,
      body: "hidden history", sanitizedBody: "hidden history", createdAt: cutoff,
    } });
    const newer = await prisma.message.create({ data: {
      id: `${marker}-message-after-clear`, conversationId: conversation.id, senderId: secondUserId,
      body: "new history", sanitizedBody: "new history", createdAt: new Date(cutoff.getTime() + 1),
    } });
    const candidates = [older, newer].map((message, index) => streamRow({
      sequence: BigInt(index + 1), id: `${marker}-history-candidate-${index}`, eventType: "MESSAGE_CREATED",
      sourceType: "MESSAGE", sourceId: message.id, actorId: secondUserId,
    }));
    expect(await authorizeEngagementEvents(firstUserId, candidates, prisma)).toEqual(new Set([candidates[1]!.id]));
    expect(await authorizeEngagementEvents(secondUserId, candidates, prisma)).toEqual(new Set(candidates.map(({ id }) => id)));
  });

  it("invalidates ended anonymous history only for its deleting member without exposing peer data", async () => {
    const cutoff = new Date("2026-09-30T10:00:00Z");
    const conversation = await prisma.conversation.create({ data: {
      id: `${marker}-anonymous-cleared`, kind: "ANONYMOUS", status: "ENDED",
      participants: { create: [{ userId: firstUserId, status: "LEFT", historyClearedAt: cutoff }, { userId: secondUserId, status: "LEFT" }] },
    } });
    const event: EventStreamRow = {
      sequence: 1n, id: `${marker}-private-history-clear`, eventType: "CONVERSATION_HISTORY_CLEARED",
      sourceType: "CONVERSATION", sourceId: conversation.id, actorId: null, payload: {}, occurredAt: cutoff,
    };
    expect(await authorizeEngagementEvents(firstUserId, [event], prisma)).toEqual(new Set([event.id]));
    expect(await authorizeEngagementEvents(secondUserId, [event], prisma)).toEqual(new Set());
    expect(await authorizeEngagementEvents(firstUserId, [{ ...event, occurredAt: new Date(cutoff.getTime() - 1) }], prisma)).toEqual(new Set());
    expect(await authorizeEngagementEvents(firstUserId, [{ ...event, actorId: secondUserId }], prisma)).toEqual(new Set());
  });

  it("filters Circle activity immediately after membership removal", async () => {
    const circle = await prisma.circle.create({
      data: {
        id: `${marker}-circle`,
        creatorId: secondUserId,
        name: "Stream authorization Circle",
        slug: `${marker}-circle`,
        description: "Guarded integration fixture",
        category: "Engineering",
        rules: "Be constructive",
        members: { create: { userId: firstUserId, status: "ACTIVE" } },
      },
    });
    const post = await prisma.circlePost.create({
      data: {
        id: `${marker}-circle-post`,
        circleId: circle.id,
        authorId: secondUserId,
        body: "not projected",
        sanitizedBody: "not projected",
      },
    });
    const candidate = streamRow({
      sequence: 2n,
      id: `${marker}-candidate-circle`,
      eventType: "CIRCLE_ACTIVITY_CREATED",
      sourceType: "CIRCLE_POST",
      sourceId: post.id,
      actorId: secondUserId,
    });
    expect(await authorizeEngagementEvents(firstUserId, [candidate], prisma)).toEqual(new Set([candidate.id]));
    await prisma.circleMember.update({
      where: { circleId_userId: { circleId: circle.id, userId: firstUserId } },
      data: { status: "REMOVED" },
    });
    expect(await authorizeEngagementEvents(firstUserId, [candidate], prisma)).toEqual(new Set());
  });
});
