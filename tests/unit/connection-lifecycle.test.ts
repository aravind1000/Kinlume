import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => {
  const database = {
    $transaction: vi.fn(), $queryRaw: vi.fn(),
    user: { findFirst: vi.fn(), count: vi.fn() },
    block: { findFirst: vi.fn(), count: vi.fn() },
    connection: { findFirst: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn() },
    connectionRequest: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    connectionFeedback: { findUnique: vi.fn(), upsert: vi.fn() },
    anonymousIntroduction: { findUnique: vi.fn(), findFirst: vi.fn() },
    conversation: { findMany: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() }, conversationMute: { count: vi.fn() },
    engagementEvent: { upsert: vi.fn() },
    notification: { upsert: vi.fn() }, auditLog: { create: vi.fn() },
    analyticsEvent: { create: vi.fn(), createMany: vi.fn() },
    match: { findMany: vi.fn(), updateMany: vi.fn() }, referral: { findMany: vi.fn(), updateMany: vi.fn() },
    reputationSignal: { findFirst: vi.fn(), create: vi.fn() }, reputation: { upsert: vi.fn() },
    message: { findFirst: vi.fn(), count: vi.fn(), create: vi.fn() },
    relationship: { update: vi.fn() },
    contentRestriction: { findFirst: vi.fn(), findMany: vi.fn() },
    moderationCheck: { create: vi.fn() },
  };
  return { database, publish: vi.fn(), moderate: vi.fn(), draft: vi.fn(), warn: vi.fn() };
});

vi.mock("@/lib/db/prisma", () => ({ prisma: mocks.database }));
vi.mock("@/lib/logging/logger", () => ({ logger: { warn: mocks.warn } }));
vi.mock("@/server/providers/realtime", () => ({ getRealtimeProvider: () => ({ publish: mocks.publish }) }));
vi.mock("@/server/providers/moderation", () => ({ getModerationProvider: () => ({ checkText: mocks.moderate }) }));
vi.mock("@/ai/services/nexus-ai", () => ({ draftIntroduction: mocks.draft }));

import { acceptConnectionRequest, createConnectionRequest, declineConnectionRequest, listConnections, sendIntroduction, submitConnectionFeedback, updateIntroductionDraft, withdrawConnectionRequest } from "@/server/services/connection-service";

const requestInput = { receiverId: "b", relationshipType: "COLLABORATION" as const, reason: "Compare our current project goals", message: "Would you like to discuss?" };
const pending = { id: "request", senderId: "a", ...requestInput, commonGround: null, status: "PENDING", respondedAt: null };
const connectedAt = new Date("2026-09-29T10:00:00.000Z");
const lastMessageAt = new Date("2026-09-29T10:05:00.000Z");
const identity = (id: string) => ({
  id,
  profile: { firstName: id.toUpperCase(), lastName: "Member", headline: `${id.toUpperCase()} headline`, avatarUrl: null, city: "Bengaluru", country: "India" },
  profilePrivacy: [],
  preference: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC" },
});
const connection = {
  id: "connection", userAId: "a", userBId: "b", requestId: "request", status: "ACTIVE", relationshipType: "COLLABORATION",
  introduction: "A safe introduction", connectedAt, endedAt: null, updatedAt: connectedAt,
  conversation: { id: "conversation", status: "ACTIVE", lastMessageAt, participants: [{ userId: "a" }, { userId: "b" }] },
  relationship: { id: "relationship", positiveFeedback: 8, negativeFeedback: 3, collaborationOutcome: "Private outcome" },
  userA: identity("a"), userB: identity("b"), feedback: [],
};
const person = (id: string) => ({ ...identity(id), goals: [], skills: [], needs: [], offers: [] });

const safeIdentity = (id: string) => ({ id, profile: identity(id).profile });
const safeConnection = (viewerId: "a" | "b", viewerFeedback: { rating: string; reason: string | null } | null = null) => ({
  id: "connection",
  relationshipType: "COLLABORATION",
  introduction: "A safe introduction",
  connectedAt,
  person: safeIdentity(viewerId === "a" ? "b" : "a"),
  conversation: { id: "conversation", lastMessageAt },
  viewerFeedback,
});

describe("connection lifecycle safety", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.database.$transaction.mockImplementation((callback) => callback(mocks.database));
    mocks.database.user.findFirst.mockImplementation(({ where }) => Promise.resolve(person(where.id)));
    mocks.database.user.count.mockResolvedValue(1);
    mocks.database.block.count.mockResolvedValue(0);
    mocks.database.connection.count.mockResolvedValue(0);
    mocks.database.connection.findMany.mockResolvedValue([]);
    mocks.database.connection.findUniqueOrThrow.mockResolvedValue(connection);
    mocks.database.connectionRequest.findMany.mockResolvedValue([]);
    mocks.database.connectionRequest.updateMany.mockResolvedValue({ count: 1 });
    mocks.database.connectionRequest.create.mockResolvedValue(pending);
    mocks.database.connection.create.mockResolvedValue(connection);
    mocks.database.anonymousIntroduction.findUnique.mockResolvedValue(null);
    mocks.database.conversation.findMany.mockResolvedValue([]);
    mocks.database.match.findMany.mockResolvedValue([{ id: "match" }]);
    mocks.database.referral.findMany.mockResolvedValue([]);
    mocks.database.reputationSignal.findFirst.mockResolvedValue(null);
    mocks.database.message.count.mockResolvedValue(0);
    mocks.database.conversationMute.count.mockResolvedValue(0);
    mocks.database.engagementEvent.upsert.mockImplementation(async ({ create }) => ({ ...create, id: `event-${create.idempotencyKey}`, sequence: 1n }));
    mocks.database.notification.upsert.mockImplementation(async ({ create }) => ({ ...create, id: `notification-${create.idempotencyKey}`, readAt: null, createdAt: new Date() }));
    mocks.database.contentRestriction.findFirst.mockResolvedValue(null);
    mocks.database.contentRestriction.findMany.mockResolvedValue([]);
    mocks.database.moderationCheck.create.mockResolvedValue({ id: "moderation-check" });
    mocks.moderate.mockResolvedValue({ decision: "ALLOW", labels: [], confidence: 0.99, provider: "test", durationMs: 1, attempts: 1 });
    mocks.draft.mockResolvedValue({ greeting: "Hello", introduction: "Compare your shared interests and goals." });
  });

  it("returns an exact outgoing request retry without duplicate notification or realtime delivery", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue(pending);
    await expect(createConnectionRequest("a", requestInput)).resolves.toEqual(pending);
    expect(mocks.database.connectionRequest.create).not.toHaveBeenCalled();
    expect(mocks.database.notification.upsert).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.database.contentRestriction.findFirst).toHaveBeenCalledWith({ where: { subjectType: "CONNECTION_REQUEST", subjectId: "request", active: true }, select: { id: true } });
  });

  it("directs a crossed request to explicit acceptance without automatically connecting", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValueOnce(null).mockResolvedValue({ ...pending, senderId: "b", receiverId: "a" });
    await expect(createConnectionRequest("a", requestInput)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Accept or decline it in Connections") });
    expect(mocks.database.connection.create).not.toHaveBeenCalled();
    expect(mocks.database.connectionRequest.updateMany).not.toHaveBeenCalled();
  });

  it.each(["40001", "40P01"])("retries a raw row-lock transaction error with SQLSTATE %s", async (code) => {
    mocks.database.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Concurrent row lock", { code: "P2010", clientVersion: "test", meta: { code } }));
    await expect(createConnectionRequest("a", requestInput)).resolves.toEqual(pending);
    expect(mocks.database.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.database.connectionRequest.create).toHaveBeenCalledOnce();
  });

  it("does not retry unrelated raw SQL errors", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("Invalid SQL", { code: "P2010", clientVersion: "test", meta: { code: "42601" } });
    mocks.database.$transaction.mockRejectedValueOnce(error);
    await expect(createConnectionRequest("a", requestInput)).rejects.toBe(error);
    expect(mocks.database.$transaction).toHaveBeenCalledOnce();
  });

  it("rejects requests whose reason is empty after sanitization", async () => {
    await expect(createConnectionRequest("a", { ...requestInput, reason: "<b> </b>" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.database.$transaction).not.toHaveBeenCalled();
  });

  it("commits a request and its durable delivery records atomically", async () => {
    await expect(createConnectionRequest("a", requestInput)).resolves.toEqual(pending);
    expect(mocks.database.notification.upsert).toHaveBeenCalledOnce();
    expect(mocks.database.engagementEvent.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("uses a fresh deterministic identity after a terminal request", async () => {
    await createConnectionRequest("a", requestInput);
    const original = mocks.database.connectionRequest.create.mock.calls[0]![0].data.id;
    mocks.database.connectionRequest.findMany.mockResolvedValue([{ id: original }]);
    await createConnectionRequest("a", requestInput);
    await createConnectionRequest("a", requestInput);
    const firstRetry = mocks.database.connectionRequest.create.mock.calls[1]![0].data.id;
    expect(firstRetry).not.toBe(original);
    expect(mocks.database.connectionRequest.create.mock.calls[2]![0].data.id).toBe(firstRetry);
  });

  it("honors the decline cooldown even when the request text changes", async () => {
    mocks.database.connectionRequest.count.mockResolvedValue(1);
    await expect(createConnectionRequest("a", requestInput)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("30 days") });
    expect(mocks.database.connectionRequest.create).not.toHaveBeenCalled();
  });

  it("returns a recoverable conflict when another tab withdraws the generation during moderation", async () => {
    mocks.database.connectionRequest.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(createConnectionRequest("a", requestInput)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("state changed") });
    expect(mocks.database.connectionRequest.create).not.toHaveBeenCalled();
  });

  it("withdraws only the sender's pending request and audits once", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue(pending);
    await expect(withdrawConnectionRequest("a", "request")).resolves.toEqual({ withdrawn: true });
    expect(mocks.database.connectionRequest.findFirst).toHaveBeenCalledWith({ where: { id: "request", senderId: "a" } });
    expect(mocks.database.connectionRequest.updateMany).toHaveBeenCalledWith({ where: { id: "request", senderId: "a", status: "PENDING" }, data: { status: "CANCELLED", respondedAt: expect.any(Date) } });
    expect(mocks.database.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ actorId: "a", action: "CONNECTION_REQUEST_WITHDRAWN" }) });
  });

  it("lets cancellation retries succeed without duplicate audit events", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue({ ...pending, status: "CANCELLED" });
    mocks.database.connectionRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(withdrawConnectionRequest("a", "request")).resolves.toEqual({ withdrawn: true });
    expect(mocks.database.auditLog.create).not.toHaveBeenCalled();
  });

  it("does not let a stale withdrawal overwrite acceptance", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValueOnce(pending).mockResolvedValueOnce(null);
    mocks.database.connectionRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(withdrawConnectionRequest("a", "request")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.database.auditLog.create).not.toHaveBeenCalled();
  });

  it("does not expose a request to a receiver or outsider trying to withdraw it", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue(null);
    await expect(withdrawConnectionRequest("outsider", "request")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.database.connectionRequest.updateMany).not.toHaveBeenCalled();
  });

  it("returns exact active, incoming, and outgoing DTOs with only the viewer's feedback", async () => {
    const createdAt = new Date("2026-09-29T09:00:00.000Z");
    mocks.database.connection.findMany.mockResolvedValue([{
      ...connection,
      feedback: [{ id: "viewer-feedback", connectionId: "connection", userId: "a", rating: "BAD_MATCH", reason: "My private reason", createdAt }],
    }]);
    mocks.database.connectionRequest.findMany
      .mockResolvedValueOnce([{
        id: "incoming", senderId: "b", receiverId: "a", relationshipType: "MENTORSHIP", reason: "Share product leadership experience", commonGround: null,
        message: "Would you be open to a short conversation?", status: "PENDING", respondedAt: null, createdAt, updatedAt: createdAt, sender: identity("b"),
      }])
      .mockResolvedValueOnce([{
        id: "outgoing", senderId: "a", receiverId: "b", relationshipType: "COLLABORATION", reason: "Compare product and engineering goals", commonGround: "TypeScript",
        message: null, status: "PENDING", respondedAt: null, createdAt, updatedAt: createdAt, receiver: identity("b"),
      }]);

    await expect(listConnections("a")).resolves.toEqual({
      connections: [safeConnection("a", { rating: "BAD_MATCH", reason: "My private reason" })],
      incoming: [{
        id: "incoming", relationshipType: "MENTORSHIP", reason: "Share product leadership experience", commonGround: null,
        message: "Would you be open to a short conversation?", createdAt, sender: safeIdentity("b"),
      }],
      outgoing: [{
        id: "outgoing", relationshipType: "COLLABORATION", reason: "Compare product and engineering goals", commonGround: "TypeScript",
        message: null, createdAt, receiver: safeIdentity("b"),
      }],
    });
    const selection = mocks.database.connection.findMany.mock.calls[0]![0].select;
    expect(selection).toBeDefined();
    expect(selection).not.toHaveProperty("relationship");
    expect(selection).toMatchObject({ feedback: { where: { userId: "a" }, select: { rating: true, reason: true } } });
  });

  it("serializes every nullable profile field for profileless active, request, and replay projections", async () => {
    const createdAt = new Date("2026-09-29T09:00:00.000Z");
    const profilelessA = { ...identity("a"), profile: null };
    const profilelessB = { ...identity("b"), profile: null };
    const expectedProfile = { firstName: null, lastName: null, headline: null, avatarUrl: null, city: null, country: null };
    mocks.database.connection.findMany.mockResolvedValue([{ ...connection, userB: profilelessB }]);
    mocks.database.connectionRequest.findMany
      .mockResolvedValueOnce([{
        id: "incoming", relationshipType: "MENTORSHIP", reason: "Share product leadership experience", commonGround: null,
        message: null, createdAt, sender: profilelessB,
      }])
      .mockResolvedValueOnce([{
        id: "outgoing", relationshipType: "COLLABORATION", reason: "Compare product and engineering goals", commonGround: null,
        message: null, createdAt, receiver: profilelessB,
      }]);

    const serializedList = JSON.parse(JSON.stringify(await listConnections("a"))) as {
      connections: Array<{ person: { profile: Record<string, unknown> } }>;
      incoming: Array<{ sender: { profile: Record<string, unknown> } }>;
      outgoing: Array<{ receiver: { profile: Record<string, unknown> } }>;
    };
    for (const profile of [serializedList.connections[0]!.person.profile, serializedList.incoming[0]!.sender.profile, serializedList.outgoing[0]!.receiver.profile]) {
      expect(Object.keys(profile).sort()).toEqual(Object.keys(expectedProfile).sort());
      expect(profile).toEqual(expectedProfile);
    }

    mocks.database.connectionRequest.findFirst.mockResolvedValue({ ...pending, status: "ACCEPTED" });
    mocks.database.connection.findFirst.mockResolvedValue({ ...connection, userA: profilelessA });
    const serializedReplay = JSON.parse(JSON.stringify(await acceptConnectionRequest("b", "request"))) as { person: { profile: Record<string, unknown> } };
    expect(Object.keys(serializedReplay.person.profile).sort()).toEqual(Object.keys(expectedProfile).sort());
    expect(serializedReplay.person.profile).toEqual(expectedProfile);
  });

  it("replays accepted requests without a second AI call, connection, or notification", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue({ ...pending, status: "ACCEPTED" });
    mocks.database.connection.findFirst.mockResolvedValue(connection);
    await expect(acceptConnectionRequest("b", "request")).resolves.toEqual(safeConnection("b"));
    expect(mocks.draft).not.toHaveBeenCalled();
    expect(mocks.database.connection.create).not.toHaveBeenCalled();
    expect(mocks.database.analyticsEvent.createMany).not.toHaveBeenCalled();
  });

  it("accepts with a neutral unsent local draft when the AI provider is unavailable", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue(pending);
    mocks.draft.mockRejectedValue(new Error("AI unavailable"));
    await expect(acceptConnectionRequest("b", "request")).resolves.toEqual(safeConnection("b"));
    expect(mocks.database.connection.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ introduction: expect.stringContaining("You both agreed to connect") }) }));
    expect(mocks.database.message.create).not.toHaveBeenCalled();
    expect(mocks.database.match.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["match"] }, status: { in: ["GENERATED", "SHOWN", "VIEWED", "SAVED"] } } }));
  });

  it("rewards only unrewarded eligible referrals and preserves a legacy activation timestamp", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue(pending);
    const activatedAt = new Date("2026-01-02T03:04:05.000Z");
    mocks.database.referral.findMany.mockResolvedValue([
      { id: "onboarded-referral", status: "ONBOARDED", activatedAt: null },
      { id: "active-referral", status: "ACTIVE", activatedAt },
    ]);
    await acceptConnectionRequest("b", "request");
    expect(mocks.database.referral.updateMany).toHaveBeenCalledWith({
      where: { id: "onboarded-referral", status: "ONBOARDED", rewardedAt: null },
      data: { status: "REWARDED", rewardType: "EXTRA_DISCOVERIES", activatedAt: expect.any(Date), rewardedAt: expect.any(Date) },
    });
    expect(mocks.database.referral.updateMany).toHaveBeenCalledWith({
      where: { id: "active-referral", status: "ACTIVE", rewardedAt: null },
      data: { status: "REWARDED", rewardType: "EXTRA_DISCOVERIES", rewardedAt: expect.any(Date) },
    });
  });

  it("rechecks account eligibility inside acceptance after generating the draft", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue(pending);
    mocks.database.user.findFirst.mockResolvedValueOnce(person("a")).mockResolvedValueOnce(person("b")).mockResolvedValueOnce(null).mockResolvedValueOnce(person("b"));
    await expect(acceptConnectionRequest("b", "request")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.database.connectionRequest.updateMany).not.toHaveBeenCalled();
    expect(mocks.database.connection.create).not.toHaveBeenCalled();
  });

  it("does not reactivate a former connection by replaying an old accepted request", async () => {
    mocks.database.connectionRequest.findFirst.mockResolvedValue({ ...pending, status: "ACCEPTED" });
    mocks.database.connection.findFirst.mockResolvedValue(null);
    await expect(acceptConnectionRequest("b", "request")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.database.connection.update).not.toHaveBeenCalled();
  });

  it("keeps an already declined request idempotent without allowing a non-recipient", async () => {
    mocks.database.connectionRequest.updateMany.mockResolvedValue({ count: 0 });
    mocks.database.connectionRequest.findFirst.mockResolvedValueOnce({ id: "request" }).mockResolvedValueOnce(null);
    await expect(declineConnectionRequest("b", "request")).resolves.toEqual({ declined: true });
    await expect(declineConnectionRequest("outsider", "request")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.database.connectionRequest.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: "request", receiverId: "outsider", status: "DECLINED" } }));
  });

  it("keeps repeated feedback from inflating counters or observations", async () => {
    const feedback = { id: "feedback", connectionId: "connection", userId: "a", rating: "USEFUL", reason: "Good discussion" };
    mocks.database.connection.findFirst.mockResolvedValue(connection);
    mocks.database.connectionFeedback.findUnique.mockResolvedValue(feedback);
    await expect(submitConnectionFeedback("a", "connection", { rating: "USEFUL" })).resolves.toEqual({ rating: "USEFUL", reason: "Good discussion" });
    expect(mocks.database.relationship.update).not.toHaveBeenCalled();
    expect(mocks.database.analyticsEvent.create).not.toHaveBeenCalled();
  });

  it("records an author-owned rating revision and adjusts aggregate counters only by the delta", async () => {
    mocks.database.connection.findFirst.mockResolvedValue(connection);
    mocks.database.connectionFeedback.findUnique.mockResolvedValue({ id: "feedback", rating: "USEFUL", reason: "Old reason" });
    mocks.database.connectionFeedback.upsert.mockResolvedValue({ id: "feedback", rating: "BAD_MATCH", reason: null });
    await expect(submitConnectionFeedback("a", "connection", { rating: "BAD_MATCH", reason: "" })).resolves.toEqual({ rating: "BAD_MATCH", reason: null });
    expect(mocks.database.relationship.update).toHaveBeenCalledWith({ where: { connectionId: "connection" }, data: { positiveFeedback: { increment: -1 }, negativeFeedback: { increment: 1 } } });
    expect(mocks.database.connectionFeedback.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { rating: "BAD_MATCH", reason: null } }));
    expect(mocks.database.analyticsEvent.create).toHaveBeenCalledWith({ data: { userId: "a", type: "CONVERSATION_RATED", metadata: { source: "connection-feedback-v2", feedbackId: "feedback", connectionId: "connection", candidateId: "b", relationshipType: "COLLABORATION", rating: "BAD_MATCH", previousRating: "USEFUL" } } });
  });

  it("rejects introduction sends when a peer is blocked between validation and commit", async () => {
    mocks.database.connection.findFirst.mockResolvedValue(connection);
    mocks.database.block.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(sendIntroduction("a", "connection", "Hello, let's compare our current goals.")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.database.message.create).not.toHaveBeenCalled();
  });

  it("does not rewrite a draft after its introduction has already been sent", async () => {
    mocks.database.connection.findFirst.mockResolvedValue(connection);
    mocks.database.message.count.mockResolvedValue(1);
    await expect(updateIntroductionDraft("a", "connection", "Hello, let's compare our current goals.")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.database.connection.update).not.toHaveBeenCalled();
  });

  it("respects a recipient's conversation mute when sending the introduction", async () => {
    mocks.database.connection.findFirst.mockResolvedValue(connection);
    mocks.database.conversationMute.count.mockResolvedValue(1);
    mocks.database.message.create.mockResolvedValue({ id: "message", type: "INTRODUCTION", createdAt: new Date() });
    await expect(sendIntroduction("a", "connection", "Hello, let's compare our current goals.")).resolves.toMatchObject({ id: "message" });
    expect(mocks.database.notification.upsert).not.toHaveBeenCalled();
  });
});
