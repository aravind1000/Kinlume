import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPresenceSnapshot, heartbeatPresence } from "@/server/services/presence-service";
import { readTypingProjection, setTypingSignal } from "@/server/services/typing-signal-service";

const databaseUrl = process.env.DATABASE_URL;
const guarded = (() => {
  if (!databaseUrl) return false;
  const parsed = new URL(databaseUrl);
  return parsed.pathname === "/nexus_test"
    && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
})();

describe.skipIf(!guarded)("privacy-safe presence and typing", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  const marker = `realtime-${randomUUID()}`;
  const viewerId = `${marker}-viewer`;
  const peerId = `${marker}-peer`;
  const conversationId = `${marker}-conversation`;
  const firstTab = randomUUID();
  const secondTab = randomUUID();

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    const now = new Date();
    await prisma.user.createMany({
      data: [
        {
          id: viewerId,
          email: `${marker}-viewer@example.test`,
          referralCode: `${marker}-viewer-ref`,
          emailVerifiedAt: now,
          adultEligibilityConfirmedAt: now,
          onboardingCompleted: true,
        },
        {
          id: peerId,
          email: `${marker}-peer@example.test`,
          referralCode: `${marker}-peer-ref`,
          emailVerifiedAt: now,
          adultEligibilityConfirmedAt: now,
          onboardingCompleted: true,
        },
      ],
    });
    await Promise.all([
      prisma.profile.create({ data: { userId: viewerId, firstName: "Viewer", lastName: "Fixture" } }),
      prisma.profile.create({ data: { userId: peerId, firstName: "Peer", lastName: "Fixture" } }),
      prisma.userPreference.create({
        data: { userId: viewerId, presenceVisibility: "EVERYONE", defaultProfileVisibility: "PUBLIC" },
      }),
      prisma.userPreference.create({
        data: { userId: peerId, presenceVisibility: "EVERYONE", defaultProfileVisibility: "PUBLIC" },
      }),
    ]);
    const connection = await prisma.connection.create({
      data: { userAId: viewerId, userBId: peerId, relationshipType: "COLLABORATION" },
    });
    await prisma.conversation.create({
      data: {
        id: conversationId,
        kind: "DIRECT",
        connectionId: connection.id,
        participants: { create: [{ userId: viewerId }, { userId: peerId }] },
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.conversation.deleteMany({ where: { id: conversationId } });
    await prisma.user.deleteMany({ where: { id: { in: [viewerId, peerId] } } });
    await prisma.$disconnect();
  });

  it("projects only current, authorized presence and removes it immediately after privacy or block changes", async () => {
    await heartbeatPresence(peerId);
    await expect(getPresenceSnapshot(viewerId, [peerId])).resolves.toEqual({ onlineUserIds: [peerId] });

    await prisma.userPreference.update({
      where: { userId: peerId },
      data: { presenceVisibility: "NOBODY" },
    });
    await expect(getPresenceSnapshot(viewerId, [peerId])).resolves.toEqual({ onlineUserIds: [] });

    await prisma.userPreference.update({
      where: { userId: peerId },
      data: { presenceVisibility: "CONNECTIONS" },
    });
    await expect(getPresenceSnapshot(viewerId, [peerId])).resolves.toEqual({ onlineUserIds: [peerId] });

    await prisma.block.create({ data: { blockerId: viewerId, blockedId: peerId } });
    await expect(getPresenceSnapshot(viewerId, [peerId])).resolves.toEqual({ onlineUserIds: [] });
    await prisma.block.delete({ where: { blockerId_blockedId: { blockerId: viewerId, blockedId: peerId } } });
  });

  it("keeps per-tab typing independent and omits an ineligible peer on the next projection", async () => {
    await setTypingSignal(peerId, conversationId, { typing: true, clientInstanceKey: firstTab });
    await setTypingSignal(peerId, conversationId, { typing: true, clientInstanceKey: secondTab });
    await setTypingSignal(peerId, conversationId, { typing: false, clientInstanceKey: firstTab });

    await expect(readTypingProjection(viewerId, conversationId)).resolves.toMatchObject({
      authorized: true,
      indicators: [{ key: peerId, label: "Peer", typing: true }],
    });

    await prisma.user.update({ where: { id: peerId }, data: { status: "SUSPENDED" } });
    await expect(readTypingProjection(viewerId, conversationId)).resolves.toMatchObject({
      authorized: true,
      indicators: [],
    });
    await expect(setTypingSignal(peerId, conversationId, { typing: true, clientInstanceKey: firstTab }))
      .rejects.toMatchObject({ status: 404 });
    await prisma.user.update({ where: { id: peerId }, data: { status: "ACTIVE" } });
  });

  it("does not create analytics, reputation, or billing usage from presence and typing", async () => {
    const sideEffectCounts = async () => ({
      analytics: await prisma.analyticsEvent.count({ where: { userId: { in: [viewerId, peerId] } } }),
      reputation: await prisma.reputationSignal.count({
        where: { OR: [{ userId: { in: [viewerId, peerId] } }, { actorId: { in: [viewerId, peerId] } }] },
      }),
      usage: await prisma.usageRecord.count({ where: { userId: { in: [viewerId, peerId] } } }),
    });
    const before = await sideEffectCounts();

    await heartbeatPresence(viewerId);
    await getPresenceSnapshot(viewerId, [peerId]);
    await setTypingSignal(peerId, conversationId, { typing: true, clientInstanceKey: firstTab });
    await readTypingProjection(viewerId, conversationId);

    expect(await sideEffectCounts()).toEqual(before);
  });
});
