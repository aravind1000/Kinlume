import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const parsed = new URL(testDatabaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) throw new Error("Anonymous introduction tests require a disposable local nexus_test database.");
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("anonymous introduction lifecycle", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let anonymous: typeof import("@/server/services/anonymous-introduction-service");
  let messaging: typeof import("@/server/services/messaging-service");
  let connections: typeof import("@/server/services/connection-service");
  let matching: typeof import("@/server/services/matching-service");
  let moderation: typeof import("@/server/services/moderation-service");
  let anonymousPolicy: typeof import("@/server/services/anonymous-introduction-policy");
  const userIds: string[] = [];
  let personSequence = 0;
  const suffix = crypto.randomUUID().slice(0, 10);

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "anonymous-introduction-test-secret-over-32-characters";
    ({ prisma } = await import("@/lib/db/prisma"));
    anonymous = await import("@/server/services/anonymous-introduction-service");
    messaging = await import("@/server/services/messaging-service");
    connections = await import("@/server/services/connection-service");
    matching = await import("@/server/services/matching-service");
    moderation = await import("@/server/services/moderation-service");
    anonymousPolicy = await import("@/server/services/anonymous-introduction-policy");
  });

  afterAll(async () => {
    if (!prisma) return;
    if (userIds.length) {
      const memberships = await prisma.conversationParticipant.findMany({ where: { userId: { in: userIds } }, select: { conversationId: true } });
      const conversationIds = [...new Set(memberships.map(({ conversationId }) => conversationId))];
      if (conversationIds.length) await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 30_000);

  async function createPerson(options: {
    status?: "ACTIVE" | "SUSPENDED";
    verified?: boolean;
    onboarded?: boolean;
    discoverable?: boolean;
    discoveryMode?: "VISIBLE" | "HIDDEN" | "OPTED_OUT";
    anonymousIntroductions?: boolean;
    messagingPermission?: "REQUESTS" | "CONNECTIONS" | "NOBODY";
    profileVisibility?: "PUBLIC" | "MATCHING_ONLY" | "CONNECTIONS_ONLY" | "PRIVATE";
  } = {}) {
    const index = personSequence++;
    const user = await prisma.user.create({ data: {
      email: `anonymous-${suffix}-${index}@nexion.test`, referralCode: `ANON-${suffix}-${index}`,
      status: options.status ?? "ACTIVE", emailVerifiedAt: options.verified === false ? null : new Date(),
      adultEligibilityConfirmedAt: new Date(),
      onboardingCompleted: options.onboarded ?? true, onboardingCompletedAt: options.onboarded === false ? null : new Date(),
      discoverable: options.discoverable ?? true, discoveryMode: options.discoveryMode ?? "VISIBLE",
      profile: { create: { firstName: `Person${index}`, lastName: "Anonymous", headline: `Builder ${index}` } },
      preference: { create: {
        anonymousIntroductions: options.anonymousIntroductions ?? true,
        messagingPermission: options.messagingPermission ?? "REQUESTS",
        defaultProfileVisibility: options.profileVisibility ?? "PUBLIC",
      } },
    } });
    userIds.push(user.id);
    return user;
  }

  async function createMatch(viewerId: string, candidateId: string, status: "GENERATED" | "SHOWN" | "VIEWED" | "SAVED" | "ACCEPTED" | "DECLINED" | "EXPIRED" = "VIEWED", dateOffset = 0) {
    return prisma.match.create({ data: {
      userId: viewerId, candidateId, score: 91, breakdown: { complementarity: 1 }, explanation: "Strong complementary goals.",
      algorithmVersion: `anonymous-test-${suffix}`, recommendationDate: new Date(Date.UTC(2026, 8, 29 - userIds.length - dateOffset)), status,
    } });
  }

  const requestInput = (matchId: string, sharedContext = "Explore an education product validation sprint together.") => ({
    matchId, relationshipType: "COLLABORATION" as const, sharedContext, durationMinutes: 5,
  });

  const identifiedInput = (receiverId: string) => ({
    receiverId,
    relationshipType: "COLLABORATION" as const,
    reason: "Compare our product validation goals and choose one practical next step.",
  });

  async function pendingPair() {
    const initiator = await createPerson();
    const recipient = await createPerson();
    const match = await createMatch(initiator.id, recipient.id);
    const introduction = await anonymous.createAnonymousIntroduction(initiator.id, requestInput(match.id));
    return { initiator, recipient, match, introduction };
  }

  it("creates one pending request and actor-less notification for sequential and concurrent exact retries", async () => {
    const initiator = await createPerson();
    const recipient = await createPerson();
    const match = await createMatch(initiator.id, recipient.id);
    const [first, second] = await Promise.all([
      anonymous.createAnonymousIntroduction(initiator.id, requestInput(match.id)),
      anonymous.createAnonymousIntroduction(initiator.id, requestInput(match.id)),
    ]);
    expect(first.id).toBe(second.id);
    expect(await prisma.anonymousIntroduction.count({ where: { pairKey: [initiator.id, recipient.id].sort().join(":") } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: recipient.id, actorId: null, type: "AI_RECOMMENDATION" } })).toBe(1);
    expect(first).not.toHaveProperty("pairKey");
    expect(first).not.toHaveProperty("recipientId");
  }, 30_000);

  it("serializes reverse-direction and different-match races to one lifecycle and one notification", async () => {
    const first = await createPerson(); const second = await createPerson();
    const firstMatch = await createMatch(first.id, second.id, "VIEWED", 0);
    const secondMatch = await createMatch(first.id, second.id, "SAVED", 1);
    const reverseMatch = await createMatch(second.id, first.id, "VIEWED", 2);
    const attempts = await Promise.allSettled([
      anonymous.createAnonymousIntroduction(first.id, requestInput(firstMatch.id)),
      anonymous.createAnonymousIntroduction(first.id, requestInput(secondMatch.id)),
      anonymous.createAnonymousIntroduction(second.id, requestInput(reverseMatch.id)),
    ]);
    expect(attempts.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter(({ status }) => status === "rejected")).toHaveLength(2);
    expect(await prisma.anonymousIntroduction.count({ where: { pairKey: [first.id, second.id].sort().join(":") } })).toBe(1);
    expect(await prisma.notification.count({ where: { actorId: null, OR: [{ userId: first.id }, { userId: second.id }], type: "AI_RECOMMENDATION" } })).toBe(1);
  }, 30_000);

  it("returns the lifecycle linked to the original match after a newer same-pair match exists", async () => {
    const first = await createPerson(); const second = await createPerson();
    const originalMatch = await createMatch(first.id, second.id, "VIEWED", 1);
    const original = await anonymous.createAnonymousIntroduction(first.id, requestInput(originalMatch.id));
    const newerMatch = await createMatch(first.id, second.id, "SAVED", 0);

    const replay = await anonymous.createAnonymousIntroduction(first.id, requestInput(originalMatch.id));

    expect(replay).toEqual(original);
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
      matchId: originalMatch.id,
      pairKey: [first.id, second.id].sort().join(":"),
    });
    expect(await prisma.anonymousIntroduction.findUnique({ where: { matchId: newerMatch.id } })).toBeNull();
  });

  it("exposes the exact match-detail availability predicate and permanently closes it after pair history", async () => {
    const first = await createPerson(); const second = await createPerson(); const match = await createMatch(first.id, second.id);
    expect(await anonymous.isAnonymousIntroductionAvailable(first.id, match.id)).toBe(true);
    expect((await matching.viewMatch(first.id, match.id)).anonymousIntroductionAvailable).toBe(true);
    await anonymous.createAnonymousIntroduction(first.id, requestInput(match.id));
    expect(await anonymous.isAnonymousIntroductionAvailable(first.id, match.id)).toBe(false);
    expect((await matching.viewMatch(first.id, match.id)).anonymousIntroductionAvailable).toBe(false);
  });

  it("re-authorizes exact retries after privacy, block, or unsafe-report state changes without exposing lifecycle state", async () => {
    const privacy = await pendingPair();
    await prisma.userPreference.update({ where: { userId: privacy.recipient.id }, data: { defaultProfileVisibility: "PRIVATE" } });
    await expect(anonymous.createAnonymousIntroduction(privacy.initiator.id, requestInput(privacy.match.id))).rejects.toMatchObject({ code: "NOT_FOUND" });

    const blocked = await pendingPair();
    await prisma.block.create({ data: { blockerId: blocked.recipient.id, blockedId: blocked.initiator.id } });
    await expect(anonymous.createAnonymousIntroduction(blocked.initiator.id, requestInput(blocked.match.id))).rejects.toMatchObject({ code: "NOT_FOUND" });

    const reported = await pendingPair();
    await prisma.report.create({ data: { reporterId: reported.recipient.id, reportedUserId: reported.initiator.id, targetType: "USER", targetId: reported.initiator.id, reason: "SCAM" } });
    await expect(anonymous.createAnonymousIntroduction(reported.initiator.id, requestInput(reported.match.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("re-authorizes a forced P2002 winner after safety changes before uniqueness recovery", async () => {
    const initiator = await createPerson(); const recipient = await createPerson();
    const match = await createMatch(initiator.id, recipient.id);
    const pairKey = [initiator.id, recipient.id].sort().join(":");
    const winner = await anonymous.createAnonymousIntroduction(initiator.id, requestInput(match.id));
    let uniquenessError: unknown;
    try {
      await prisma.anonymousIntroduction.create({ data: {
        matchId: match.id,
        pairKey,
        initiatorId: initiator.id,
        recipientId: recipient.id,
        relationshipType: "COLLABORATION",
        sharedContext: "A losing duplicate that must enter uniqueness recovery.",
        durationMinutes: 5,
        requestExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
      } });
    } catch (error) {
      uniquenessError = error;
    }
    expect(uniquenessError).toMatchObject({ code: "P2002" });
    expect(anonymousPolicy.isAnonymousIntroductionUniquenessConflict(uniquenessError)).toBe(true);

    // This state appears after the losing insert failed but before the same
    // production recovery function performs its fresh, locked authorization.
    await prisma.block.create({ data: { blockerId: recipient.id, blockedId: initiator.id, reason: "Safety changed before recovery" } });

    await expect(anonymous.recoverAnonymousIntroductionCreateConflict(uniquenessError, initiator.id, match.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: winner.id } })).toMatchObject({ matchId: match.id, pairKey });
    expect(await prisma.notification.count({ where: { userId: recipient.id, metadata: { path: ["anonymousIntroductionId"], equals: winner.id } } })).toBe(1);
  });

  it("enforces exact active match ownership and all inactive match states", async () => {
    for (const status of ["GENERATED", "SHOWN", "VIEWED", "SAVED"] as const) {
      const initiator = await createPerson(); const recipient = await createPerson(); const match = await createMatch(initiator.id, recipient.id, status);
      await expect(anonymous.createAnonymousIntroduction(initiator.id, requestInput(match.id))).resolves.toMatchObject({ status: "PENDING" });
    }
    for (const status of ["ACCEPTED", "DECLINED", "EXPIRED"] as const) {
      const initiator = await createPerson(); const recipient = await createPerson(); const match = await createMatch(initiator.id, recipient.id, status);
      await expect(anonymous.createAnonymousIntroduction(initiator.id, requestInput(match.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const owner = await createPerson(); const recipient = await createPerson(); const outsider = await createPerson(); const match = await createMatch(owner.id, recipient.id);
    await expect(anonymous.createAnonymousIntroduction(outsider.id, requestInput(match.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);

  it("enforces account, discovery, mutual opt-in, private profile, and exact REQUESTS eligibility", async () => {
    const cases = [
      { viewer: { status: "SUSPENDED" as const }, recipient: {} },
      { viewer: { verified: false }, recipient: {} },
      { viewer: { onboarded: false }, recipient: {} },
      { viewer: { discoveryMode: "OPTED_OUT" as const }, recipient: {} },
      { viewer: { anonymousIntroductions: false }, recipient: {} },
      { viewer: {}, recipient: { status: "SUSPENDED" as const } },
      { viewer: {}, recipient: { discoverable: false } },
      { viewer: {}, recipient: { discoveryMode: "HIDDEN" as const } },
      { viewer: {}, recipient: { anonymousIntroductions: false } },
      { viewer: {}, recipient: { messagingPermission: "CONNECTIONS" as const } },
      { viewer: {}, recipient: { profileVisibility: "PRIVATE" as const } },
    ];
    for (const options of cases) {
      const initiator = await createPerson(options.viewer); const recipient = await createPerson(options.recipient); const match = await createMatch(initiator.id, recipient.id);
      await expect(anonymous.createAnonymousIntroduction(initiator.id, requestInput(match.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  }, 30_000);

  it("enforces database pair, participant, and duration CHECK constraints", async () => {
    const expectConstraint = async (promise: Promise<unknown>, constraint: string) => {
      await expect(promise).rejects.toThrow(new RegExp(constraint));
    };
    const [first, second, third, fourth, fifth] = await Promise.all([createPerson(), createPerson(), createPerson(), createPerson(), createPerson()]);
    const [pairMatch, distinctMatch, durationMatch] = await Promise.all([
      createMatch(first.id, second.id), createMatch(third.id, fourth.id), createMatch(first.id, fifth.id),
    ]);
    await expectConstraint(prisma.anonymousIntroduction.create({ data: { matchId: pairMatch.id, pairKey: `${[first.id, second.id].sort().join(":")}:invalid`, initiatorId: first.id, recipientId: second.id, relationshipType: "COLLABORATION", sharedContext: "Safe context", durationMinutes: 5, requestExpiresAt: new Date(Date.now() + 60_000) } }), "AnonymousIntroduction_pair_sorted_check");
    await expectConstraint(prisma.anonymousIntroduction.create({ data: { matchId: distinctMatch.id, pairKey: `${third.id}:${third.id}`, initiatorId: third.id, recipientId: third.id, relationshipType: "COLLABORATION", sharedContext: "Safe context", durationMinutes: 5, requestExpiresAt: new Date(Date.now() + 60_000) } }), "AnonymousIntroduction_distinct_users_check");
    await expectConstraint(prisma.anonymousIntroduction.create({ data: { matchId: durationMatch.id, pairKey: [first.id, fifth.id].sort().join(":"), initiatorId: first.id, recipientId: fifth.id, relationshipType: "COLLABORATION", sharedContext: "Safe context", durationMinutes: 4, requestExpiresAt: new Date(Date.now() + 60_000) } }), "AnonymousIntroduction_duration_check");
  });

  it("accepts only as recipient, starts the configured expiry at acceptance, and is idempotent", async () => {
    const { initiator, recipient, introduction } = await pendingPair();
    await expect(anonymous.acceptAnonymousIntroduction(initiator.id, introduction.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const acceptedAt = Date.now();
    const [first, second] = await Promise.all([
      anonymous.acceptAnonymousIntroduction(recipient.id, introduction.id),
      anonymous.acceptAnonymousIntroduction(recipient.id, introduction.id),
    ]);
    expect(first.conversationId).toBe(second.conversationId);
    const stored = await prisma.conversation.findUniqueOrThrow({ where: { id: first.conversationId! } });
    expect(stored.anonymousExpiresAt!.getTime()).toBeGreaterThanOrEqual(acceptedAt + 5 * 60_000 - 1_000);
    expect(stored.anonymousExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60_000 + 1_000);
    expect(await prisma.conversationParticipant.count({ where: { conversationId: stored.id, status: "ACTIVE" } })).toBe(2);
    expect(await prisma.notification.count({ where: { userId: initiator.id, actorId: null, actionUrl: `/messages?conversation=${stored.id}` } })).toBe(1);
  }, 30_000);

  it("keeps messaging and reveal closed before acceptance and applies the contact guard after acceptance", async () => {
    const { initiator, recipient, introduction } = await pendingPair();
    await expect(messaging.consentToIdentityReveal(initiator.id, "missing-conversation")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const accepted = await anonymous.acceptAnonymousIntroduction(recipient.id, introduction.id);
    await expect(messaging.sendMessage(initiator.id, accepted.conversationId!, { body: "Email me at hidden@example.com", clientMutationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(messaging.sendMessage(initiator.id, accepted.conversationId!, { body: "find me:@private_handle", clientMutationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await prisma.message.count({ where: { conversationId: accepted.conversationId! } })).toBe(0);
    expect(await prisma.notification.count({ where: { type: "MESSAGE", metadata: { path: ["conversationId"], equals: accepted.conversationId! } } })).toBe(0);
    const clientMutationId = crypto.randomUUID();
    const safe = await messaging.sendMessage(initiator.id, accepted.conversationId!, { body: "Let's compare one validation experiment.", clientMutationId });
    await expect(messaging.sendMessage(initiator.id, accepted.conversationId!, { body: "Let's compare one validation experiment.", clientMutationId })).resolves.toMatchObject({ id: safe.id });
    await expect(messaging.sendMessage(initiator.id, accepted.conversationId!, { body: "Changed anonymous content.", clientMutationId })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.message.count({ where: { conversationId: accepted.conversationId!, senderId: initiator.id, clientMutationId } })).toBe(1);
    const durableEvents = await prisma.engagementEvent.findMany({ where: { eventType: "ANONYMOUS_MESSAGE_CREATED", sourceType: "CONVERSATION", sourceId: accepted.conversationId! } });
    expect(durableEvents).toHaveLength(2);
    for (const event of durableEvents) {
      expect(event).toMatchObject({ actorId: null, sourceType: "CONVERSATION", sourceId: accepted.conversationId!, payload: {} });
      expect(event.idempotencyKey).not.toContain(safe.id);
      expect(event.idempotencyKey).not.toContain(initiator.id);
      expect(event.idempotencyKey).not.toContain(recipient.id);
    }
    expect(await prisma.notification.findFirst({ where: { userId: recipient.id, type: "MESSAGE", actionUrl: `/messages?conversation=${accepted.conversationId!}` } })).toMatchObject({ actorId: null, metadata: {}, body: "Open the conversation to read it." });
    await expect(messaging.editMessage(initiator.id, safe.id, "Call me on +91 98765 43210")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(messaging.reactToMessage(recipient.id, safe.id, "9876543210")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await prisma.messageReaction.count({ where: { messageId: safe.id } })).toBe(0);
    expect(await prisma.message.findUniqueOrThrow({ where: { id: safe.id } })).toMatchObject({ sanitizedBody: "Let's compare one validation experiment." });
  });

  it("persists accepted-deadline expiry before rejecting send, edit, reaction, typing, and reveal", async () => {
    const pair = await pendingPair();
    const accepted = await anonymous.acceptAnonymousIntroduction(pair.recipient.id, pair.introduction.id);
    const message = await messaging.sendMessage(pair.initiator.id, accepted.conversationId!, { body: "A safe experiment before the deadline.", clientMutationId: crypto.randomUUID() });
    const deadline = new Date(Date.now() - 1_000);
    await prisma.conversation.update({ where: { id: accepted.conversationId! }, data: { anonymousExpiresAt: deadline } });
    await expect(messaging.sendMessage(pair.initiator.id, accepted.conversationId!, { body: "This must not persist.", clientMutationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.editMessage(pair.initiator.id, message.id, "This edit must not persist.")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.reactToMessage(pair.recipient.id, message.id, "👍")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.setTyping(pair.initiator.id, accepted.conversationId!, true)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.consentToIdentityReveal(pair.initiator.id, accepted.conversationId!)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } })).toMatchObject({ status: "ENDED" });
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: pair.introduction.id } })).toMatchObject({ status: "EXPIRED", terminalAt: deadline });
    const expiryEvents = await prisma.engagementEvent.findMany({
      where: { eventType: "ANONYMOUS_INTRODUCTION_UPDATED", sourceId: pair.introduction.id, idempotencyKey: { startsWith: "anonymous.introduction.expired:" } },
      orderBy: { recipientId: "asc" },
    });
    expect(expiryEvents).toHaveLength(2);
    for (const event of expiryEvents) expect(event).toMatchObject({ actorId: null, payload: { anonymousIntroductionId: pair.introduction.id, conversationId: accepted.conversationId } });
    expect(await prisma.message.count({ where: { conversationId: accepted.conversationId! } })).toBe(1);
  }, 30_000);

  it("rechecks pair blocks and open unsafe reports under the message mutation lock", async () => {
    const pair = await pendingPair();
    const accepted = await anonymous.acceptAnonymousIntroduction(pair.recipient.id, pair.introduction.id);
    const message = await messaging.sendMessage(pair.initiator.id, accepted.conversationId!, { body: "Safe message before the report.", clientMutationId: crypto.randomUUID() });
    await prisma.report.create({ data: { reporterId: pair.recipient.id, reportedUserId: pair.initiator.id, targetType: "USER", targetId: pair.initiator.id, reason: "UNSAFE_BEHAVIOR" } });
    await Promise.all([
      messaging.sendMessage(pair.initiator.id, accepted.conversationId!, { body: "Blocked send", clientMutationId: crypto.randomUUID() }),
      messaging.editMessage(pair.initiator.id, message.id, "Blocked edit"),
      messaging.reactToMessage(pair.recipient.id, message.id, "👍"),
      messaging.setTyping(pair.initiator.id, accepted.conversationId!, true),
      messaging.consentToIdentityReveal(pair.initiator.id, accepted.conversationId!),
    ].map((operation) => expect(operation).rejects.toMatchObject({ code: "CONFLICT" })));
    expect(await prisma.message.count({ where: { conversationId: accepted.conversationId! } })).toBe(1);
  });

  it("serializes reveal-vs-end and reveal-vs-block without an active connection on a terminal thread", async () => {
    const ended = await pendingPair();
    const endedAccepted = await anonymous.acceptAnonymousIntroduction(ended.recipient.id, ended.introduction.id);
    await messaging.consentToIdentityReveal(ended.initiator.id, endedAccepted.conversationId!);
    await Promise.allSettled([
      messaging.consentToIdentityReveal(ended.recipient.id, endedAccepted.conversationId!),
      messaging.endAnonymousConversation(ended.initiator.id, endedAccepted.conversationId!),
    ]);
    const endedConversation = await prisma.conversation.findUniqueOrThrow({ where: { id: endedAccepted.conversationId! } });
    expect(endedConversation.status).toBe("ENDED");
    if (endedConversation.connectionId) expect(await prisma.connection.findUniqueOrThrow({ where: { id: endedConversation.connectionId } })).toMatchObject({ status: "ENDED" });

    const blocked = await pendingPair();
    const blockedAccepted = await anonymous.acceptAnonymousIntroduction(blocked.recipient.id, blocked.introduction.id);
    await messaging.consentToIdentityReveal(blocked.initiator.id, blockedAccepted.conversationId!);
    await Promise.allSettled([
      messaging.consentToIdentityReveal(blocked.recipient.id, blockedAccepted.conversationId!),
      anonymous.blockAnonymousIntroduction(blocked.recipient.id, blocked.introduction.id, "Stop contact"),
    ]);
    const blockedConversation = await prisma.conversation.findUniqueOrThrow({ where: { id: blockedAccepted.conversationId! } });
    expect(blockedConversation.status).toBe("ENDED");
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: blocked.introduction.id } })).toMatchObject({ status: "BLOCKED" });
    expect(await prisma.connection.count({ where: { ...({ OR: [{ userAId: blocked.initiator.id, userBId: blocked.recipient.id }, { userAId: blocked.recipient.id, userBId: blocked.initiator.id }] }), status: "ACTIVE" } })).toBe(0);
  }, 30_000);

  it("serializes edit-vs-end and prevents reactions after a soft delete", async () => {
    const pair = await pendingPair();
    const accepted = await anonymous.acceptAnonymousIntroduction(pair.recipient.id, pair.introduction.id);
    const message = await messaging.sendMessage(pair.initiator.id, accepted.conversationId!, { body: "Original safe context.", clientMutationId: crypto.randomUUID() });
    await Promise.allSettled([
      messaging.editMessage(pair.initiator.id, message.id, "Updated safe context."),
      messaging.endAnonymousConversation(pair.recipient.id, accepted.conversationId!),
    ]);
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } })).toMatchObject({ status: "ENDED" });
    await expect(messaging.editMessage(pair.initiator.id, message.id, "Late edit must fail.")).rejects.toMatchObject({ code: "CONFLICT" });

    const deletePair = await pendingPair();
    const deleteAccepted = await anonymous.acceptAnonymousIntroduction(deletePair.recipient.id, deletePair.introduction.id);
    const deletedMessage = await messaging.sendMessage(deletePair.initiator.id, deleteAccepted.conversationId!, { body: "Delete this safe context.", clientMutationId: crypto.randomUUID() });
    await messaging.deleteMessage(deletePair.initiator.id, deletedMessage.id);
    await expect(messaging.reactToMessage(deletePair.recipient.id, deletedMessage.id, "👍")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.messageReaction.count({ where: { messageId: deletedMessage.id } })).toBe(0);
  }, 30_000);

  it("declines, expires, blocks, and reports requests without reopening or leaking peer state", async () => {
    const declined = await pendingPair();
    await expect(anonymous.declineAnonymousIntroduction(declined.initiator.id, declined.introduction.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(anonymous.declineAnonymousIntroduction(declined.recipient.id, declined.introduction.id)).resolves.toMatchObject({ status: "DECLINED" });
    await expect(anonymous.declineAnonymousIntroduction(declined.recipient.id, declined.introduction.id)).resolves.toMatchObject({ status: "DECLINED" });
    await expect(connections.createConnectionRequest(declined.recipient.id, { receiverId: declined.initiator.id, relationshipType: "COLLABORATION", reason: "Compare our product validation goals." })).rejects.toMatchObject({ code: "CONFLICT" });

    const expired = await pendingPair();
    const requestDeadline = new Date(Date.now() - 60_000);
    await prisma.anonymousIntroduction.update({ where: { id: expired.introduction.id }, data: { requestExpiresAt: requestDeadline } });
    await expect(anonymous.acceptAnonymousIntroduction(expired.recipient.id, expired.introduction.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: expired.introduction.id } })).toMatchObject({ status: "EXPIRED", terminalAt: requestDeadline });
    const pendingExpiryEvents = await prisma.engagementEvent.findMany({ where: {
      eventType: "ANONYMOUS_INTRODUCTION_UPDATED",
      sourceId: expired.introduction.id,
      idempotencyKey: { startsWith: "anonymous.introduction.expired:" },
    } });
    expect(pendingExpiryEvents).toHaveLength(2);
    for (const event of pendingExpiryEvents) expect(event).toMatchObject({ actorId: null, payload: { anonymousIntroductionId: expired.introduction.id } });

    const blocked = await pendingPair();
    await anonymous.blockAnonymousIntroduction(blocked.recipient.id, blocked.introduction.id, "No contact requested");
    expect(await prisma.block.count({ where: { blockerId: blocked.recipient.id, blockedId: blocked.initiator.id } })).toBe(1);
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: blocked.introduction.id } })).toMatchObject({ status: "BLOCKED", terminalAt: expect.any(Date) });

    const reported = await pendingPair();
    const receipt = await moderation.createReport(reported.recipient.id, { targetType: "ANONYMOUS_INTRODUCTION", targetId: reported.introduction.id, reason: "UNSAFE_BEHAVIOR", details: "The shared context felt unsafe." });
    expect(Object.keys(receipt).sort()).toEqual(["createdAt", "id", "status"]);
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: reported.introduction.id } })).toMatchObject({ status: "ENDED", terminalAt: expect.any(Date) });
  }, 30_000);

  it("keeps pre-acceptance blocking recipient-only, timestamps the block decision, and redacts blocked list state", async () => {
    const oldTerminal = new Date("2026-01-02T03:04:05.000Z");
    const cases: Array<{ pair: Awaited<ReturnType<typeof pendingPair>>; prepare: () => Promise<void> }> = [];

    const declined = await pendingPair();
    cases.push({ pair: declined, prepare: async () => {
      await anonymous.declineAnonymousIntroduction(declined.recipient.id, declined.introduction.id);
      await prisma.anonymousIntroduction.update({ where: { id: declined.introduction.id }, data: { terminalAt: oldTerminal, respondedAt: oldTerminal } });
    } });

    const expired = await pendingPair();
    cases.push({ pair: expired, prepare: async () => {
      await prisma.anonymousIntroduction.update({ where: { id: expired.introduction.id }, data: { requestExpiresAt: oldTerminal } });
      await expect(anonymous.acceptAnonymousIntroduction(expired.recipient.id, expired.introduction.id)).rejects.toMatchObject({ code: "CONFLICT" });
    } });

    const reported = await pendingPair();
    cases.push({ pair: reported, prepare: async () => {
      await moderation.createReport(reported.recipient.id, { targetType: "ANONYMOUS_INTRODUCTION", targetId: reported.introduction.id, reason: "OTHER" });
      await prisma.anonymousIntroduction.update({ where: { id: reported.introduction.id }, data: { terminalAt: oldTerminal } });
    } });

    for (const { pair, prepare } of cases) {
      await prepare();
      await expect(anonymous.blockAnonymousIntroduction(pair.initiator.id, pair.introduction.id, "Initiator must not discover the recipient")).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await prisma.block.count({ where: { blockerId: pair.initiator.id, blockedId: pair.recipient.id } })).toBe(0);
      const blocked = await anonymous.blockAnonymousIntroduction(pair.recipient.id, pair.introduction.id, "Recipient chose to block");
      expect(blocked).toMatchObject({ status: "BLOCKED" });
      const firstDecisionAt = (await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: pair.introduction.id } })).terminalAt!;
      expect(firstDecisionAt.getTime()).toBeGreaterThan(oldTerminal.getTime());
      await anonymous.blockAnonymousIntroduction(pair.recipient.id, pair.introduction.id, "Idempotent retry");
      expect((await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: pair.introduction.id } })).terminalAt).toEqual(firstDecisionAt);
      for (const viewerId of [pair.initiator.id, pair.recipient.id]) {
        const publicItem = (await anonymous.listAnonymousIntroductions(viewerId)).find(({ id }) => id === pair.introduction.id);
        expect(publicItem).toMatchObject({ status: "ENDED" });
        expect(JSON.stringify(publicItem)).not.toContain("BLOCKED");
        expect(JSON.stringify(await anonymous.listAnonymousNotifications(viewerId))).not.toMatch(/block/i);
      }
    }

    const generic = await pendingPair();
    await anonymous.declineAnonymousIntroduction(generic.recipient.id, generic.introduction.id);
    await prisma.anonymousIntroduction.update({ where: { id: generic.introduction.id }, data: { terminalAt: oldTerminal, respondedAt: oldTerminal } });
    await moderation.blockUser(generic.recipient.id, generic.initiator.id, "Safety block");
    const firstGenericDecisionAt = (await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: generic.introduction.id } })).terminalAt!;
    expect(firstGenericDecisionAt.getTime()).toBeGreaterThan(oldTerminal.getTime());
    const genericBlockEvents = await prisma.engagementEvent.findMany({ where: {
      eventType: "ANONYMOUS_INTRODUCTION_UPDATED",
      sourceId: generic.introduction.id,
      idempotencyKey: { startsWith: "anonymous.introduction.blocked:" },
    } });
    expect(genericBlockEvents).toHaveLength(2);
    for (const event of genericBlockEvents) expect(event).toMatchObject({ actorId: null, payload: { anonymousIntroductionId: generic.introduction.id } });
    await moderation.blockUser(generic.recipient.id, generic.initiator.id, "Safety block retry");
    expect((await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: generic.introduction.id } })).terminalAt).toEqual(firstGenericDecisionAt);

    const acceptedGeneric = await pendingPair();
    const acceptedConversation = await anonymous.acceptAnonymousIntroduction(acceptedGeneric.recipient.id, acceptedGeneric.introduction.id);
    await moderation.blockUser(acceptedGeneric.recipient.id, acceptedGeneric.initiator.id, "End anonymous contact");
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: acceptedGeneric.introduction.id } })).toMatchObject({ status: "BLOCKED" });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: acceptedConversation.conversationId! } })).toMatchObject({ status: "ENDED" });
    const acceptedGenericEvents = await prisma.engagementEvent.findMany({ where: {
      eventType: "ANONYMOUS_INTRODUCTION_UPDATED",
      sourceId: acceptedGeneric.introduction.id,
      idempotencyKey: { startsWith: "anonymous.introduction.blocked:" },
    } });
    expect(acceptedGenericEvents).toHaveLength(2);
    for (const event of acceptedGenericEvents) expect(event).toMatchObject({
      actorId: null,
      payload: { anonymousIntroductionId: acceptedGeneric.introduction.id, conversationId: acceptedConversation.conversationId },
    });
  }, 30_000);

  it("prevents identified-request bypass in both directions and releases only after the persisted 30-day terminal cooldown", async () => {
    for (const reverse of [false, true]) {
      const pending = await pendingPair();
      await expect(connections.createConnectionRequest(reverse ? pending.recipient.id : pending.initiator.id, identifiedInput(reverse ? pending.initiator.id : pending.recipient.id))).rejects.toMatchObject({ code: "CONFLICT" });

      const declined = await pendingPair();
      await anonymous.declineAnonymousIntroduction(declined.recipient.id, declined.introduction.id);
      await expect(connections.createConnectionRequest(reverse ? declined.recipient.id : declined.initiator.id, identifiedInput(reverse ? declined.initiator.id : declined.recipient.id))).rejects.toMatchObject({ code: "CONFLICT" });
    }

    const cooled = await pendingPair();
    await anonymous.declineAnonymousIntroduction(cooled.recipient.id, cooled.introduction.id);
    const oldTerminal = new Date(Date.now() - 31 * 24 * 60 * 60_000);
    await prisma.anonymousIntroduction.update({ where: { id: cooled.introduction.id }, data: { terminalAt: oldTerminal, respondedAt: oldTerminal } });
    await expect(connections.createConnectionRequest(cooled.recipient.id, identifiedInput(cooled.initiator.id))).resolves.toMatchObject({ status: "PENDING" });
  }, 30_000);

  it("rejects blocks, unsafe reports, connection history, request cooldowns, and any pair conversation history", async () => {
    const blockers = await Promise.all([createPerson(), createPerson()]);
    await prisma.block.create({ data: { blockerId: blockers[1].id, blockedId: blockers[0].id } });
    const blockedMatch = await createMatch(blockers[0].id, blockers[1].id);
    await expect(anonymous.createAnonymousIntroduction(blockers[0].id, requestInput(blockedMatch.id))).rejects.toMatchObject({ code: "NOT_FOUND" });

    const unsafe = await Promise.all([createPerson(), createPerson()]);
    await prisma.report.create({ data: { reporterId: unsafe[1].id, reportedUserId: unsafe[0].id, targetType: "USER", targetId: unsafe[0].id, reason: "SCAM" } });
    const unsafeMatch = await createMatch(unsafe[0].id, unsafe[1].id);
    await expect(anonymous.createAnonymousIntroduction(unsafe[0].id, requestInput(unsafeMatch.id))).rejects.toMatchObject({ code: "NOT_FOUND" });

    const history = await Promise.all([createPerson(), createPerson()]);
    await prisma.conversation.create({ data: { kind: "ANONYMOUS", status: "ARCHIVED", anonymousExpiresAt: new Date(Date.now() - 60_000), participants: { create: history.map(({ id }, index) => ({ userId: id, anonymousLabel: index ? "Comet" : "Aurora" })) } } });
    const historyMatch = await createMatch(history[0].id, history[1].id);
    await expect(anonymous.createAnonymousIntroduction(history[0].id, requestInput(historyMatch.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);

  it("applies pair safety, connection, identified-request, and conversation-history exclusions in both directions", async () => {
    for (const reverse of [false, true]) {
      const first = await createPerson(); const second = await createPerson();
      await prisma.block.create({ data: { blockerId: reverse ? second.id : first.id, blockedId: reverse ? first.id : second.id } });
      await expect(anonymous.createAnonymousIntroduction(first.id, requestInput((await createMatch(first.id, second.id)).id))).rejects.toMatchObject({ code: "NOT_FOUND" });

      const reporter = await createPerson(); const reported = await createPerson();
      await prisma.report.create({ data: { reporterId: reverse ? reported.id : reporter.id, reportedUserId: reverse ? reporter.id : reported.id, targetType: "USER", targetId: reverse ? reporter.id : reported.id, reason: "HARASSMENT" } });
      await expect(anonymous.createAnonymousIntroduction(reporter.id, requestInput((await createMatch(reporter.id, reported.id)).id))).rejects.toMatchObject({ code: "NOT_FOUND" });

      const requestFirst = await createPerson(); const requestSecond = await createPerson();
      await prisma.connectionRequest.create({ data: { senderId: reverse ? requestSecond.id : requestFirst.id, receiverId: reverse ? requestFirst.id : requestSecond.id, relationshipType: "COLLABORATION", reason: "Existing consent flow", status: reverse ? "DECLINED" : "PENDING", respondedAt: reverse ? new Date() : null } });
      await expect(anonymous.createAnonymousIntroduction(requestFirst.id, requestInput((await createMatch(requestFirst.id, requestSecond.id)).id))).rejects.toMatchObject({ code: "NOT_FOUND" });
    }

    for (const status of ["ACTIVE", "ENDED"] as const) {
      const first = await createPerson(); const second = await createPerson();
      const [userAId, userBId] = [first.id, second.id].sort() as [string, string];
      await prisma.connection.create({ data: { userAId, userBId, status, relationshipType: "COLLABORATION", introduction: "Historical consent" } });
      await expect(anonymous.createAnonymousIntroduction(first.id, requestInput((await createMatch(first.id, second.id)).id))).rejects.toMatchObject({ code: "NOT_FOUND" });
    }

    for (const kind of ["DIRECT", "ANONYMOUS"] as const) for (const status of ["ACTIVE", "ENDED", "ARCHIVED"] as const) {
      const first = await createPerson(); const second = await createPerson();
      await prisma.conversation.create({ data: { kind, status, anonymousExpiresAt: kind === "ANONYMOUS" ? new Date(Date.now() - 60_000) : null, participants: { create: [{ userId: first.id }, { userId: second.id }] } } });
      await expect(anonymous.createAnonymousIntroduction(first.id, requestInput((await createMatch(first.id, second.id)).id))).rejects.toMatchObject({ code: "NOT_FOUND" });
    }

    const first = await createPerson(); const second = await createPerson(); const unrelatedA = await createPerson(); const unrelatedB = await createPerson();
    await prisma.connectionRequest.create({ data: { senderId: unrelatedA.id, receiverId: unrelatedB.id, relationshipType: "COLLABORATION", reason: "Unrelated pending request" } });
    await expect(anonymous.createAnonymousIntroduction(first.id, requestInput((await createMatch(first.id, second.id)).id))).resolves.toMatchObject({ status: "PENDING" });
  }, 45_000);

  it("excludes orphan accepted identified requests in both directions", async () => {
    for (const reverse of [false, true]) {
      const first = await createPerson(); const second = await createPerson();
      await prisma.connectionRequest.create({ data: {
        senderId: reverse ? second.id : first.id,
        receiverId: reverse ? first.id : second.id,
        relationshipType: "COLLABORATION",
        reason: "Previously accepted identified consent",
        status: "ACCEPTED",
        respondedAt: new Date(),
      } });
      const match = await createMatch(first.id, second.id);
      await expect(anonymous.createAnonymousIntroduction(first.id, requestInput(match.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await prisma.anonymousIntroduction.count({ where: { matchId: match.id } })).toBe(0);
    }
  });

  it("returns exact redacted request, conversation, message, reaction, typing, and notification projections", async () => {
    const { initiator, recipient, introduction } = await pendingPair();
    const listed = await anonymous.listAnonymousIntroductions(recipient.id);
    expect(listed).toContainEqual(expect.objectContaining({ id: introduction.id, direction: "RECEIVED" }));
    expect(listed.find(({ id }) => id === introduction.id)).not.toHaveProperty("initiatorId");
    const accepted = await anonymous.acceptAnonymousIntroduction(recipient.id, introduction.id);
    const message = await messaging.sendMessage(initiator.id, accepted.conversationId!, { body: "A safe first experiment.", clientMutationId: crypto.randomUUID() });
    const reaction = await messaging.reactToMessage(recipient.id, message.id, "👍");
    expect(Object.keys(reaction).sort()).toEqual(["createdAt", "emoji", "mine"].sort());
    await messaging.updateConversationInbox(initiator.id, accepted.conversationId!, { starred: true, archived: true, folder: "OTHER", markedUnread: true });
    const conversation = await messaging.getConversation(recipient.id, accepted.conversationId!);
    expect(Object.keys(conversation).sort()).toEqual(["anonymousExpiresAt", "createdAt", "id", "identityRevealedAt", "inbox", "kind", "lastMessageAt", "lastReadAt", "muted", "mutedUntil", "participants", "status", "title", "unread"].sort());
    expect(Object.keys(conversation.inbox).sort()).toEqual(["archived", "folder", "markedUnread", "starred"].sort());
    expect(conversation.inbox).toEqual({ starred: false, archived: false, folder: "FOCUSED", markedUnread: false });
    expect((await messaging.getConversation(initiator.id, accepted.conversationId!)).inbox)
      .toEqual({ starred: true, archived: true, folder: "OTHER", markedUnread: true });
    expect(conversation.participants).toContainEqual({ isViewer: false, anonymousLabel: expect.any(String) });
    for (const participant of conversation.participants) {
      for (const field of ["inbox", "starredAt", "archivedAt", "inboxFolder", "markedUnreadAt", "lastReadAt"]) {
        expect(participant).not.toHaveProperty(field);
      }
    }
    const history = await messaging.listMessages(recipient.id, accepted.conversationId!, 20);
    expect(Object.keys(history.messages[0]!).sort()).toEqual(["attachments", "body", "conversationId", "createdAt", "deliveredAt", "editedAt", "id", "mine", "reactions", "readAt", "replyToId", "type"].sort());
    expect(history.messages[0]).toMatchObject({ deliveredAt: null, readAt: null });
    expect(await messaging.setTyping(initiator.id, accepted.conversationId!, true)).toEqual({ conversationId: accepted.conversationId, anonymousLabel: expect.any(String), typing: true, occurredAt: expect.any(String), expiresInSeconds: 10 });
    const notifications = await anonymous.listAnonymousNotifications(recipient.id);
    for (const notification of notifications) expect(Object.keys(notification).sort()).toEqual(["actionUrl", "body", "createdAt", "id", "readAt", "title", "type"].sort());
  });

  it("hides one-sided consent and converges concurrent mutual reveal exactly once", async () => {
    const { initiator, recipient, match, introduction } = await pendingPair();
    const inviterA = await createPerson(); const inviterB = await createPerson();
    await prisma.referral.createMany({ data: [
      { inviterId: inviterA.id, recipientId: initiator.id, code: inviterA.referralCode, status: "ONBOARDED", onboardedAt: new Date() },
      { inviterId: inviterB.id, recipientId: recipient.id, code: inviterB.referralCode, status: "ACTIVE", activatedAt: new Date() },
    ] });
    const accepted = await anonymous.acceptAnonymousIntroduction(recipient.id, introduction.id);
    expect(await messaging.consentToIdentityReveal(initiator.id, accepted.conversationId!)).toEqual({ consented: true, revealed: false });
    const recipientView = await messaging.getConversation(recipient.id, accepted.conversationId!);
    expect(recipientView.participants.find((participant) => !participant.isViewer)).toEqual({ isViewer: false, anonymousLabel: expect.any(String) });
    const results = await Promise.all([
      messaging.consentToIdentityReveal(recipient.id, accepted.conversationId!),
      messaging.consentToIdentityReveal(recipient.id, accepted.conversationId!),
    ]);
    expect(results.every(({ revealed }) => revealed)).toBe(true);
    const stored = await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } });
    expect(stored).toMatchObject({ identityRevealedAt: expect.any(Date), anonymousExpiresAt: null, connectionId: expect.any(String) });
    const revealedConnectionId = stored.connectionId!;
    const [userAId, userBId] = [initiator.id, recipient.id].sort() as [string, string];
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: revealedConnectionId } })).toMatchObject({
      userAId, userBId, relationshipType: "COLLABORATION", introduction: "Explore an education product validation sprint together.",
    });
    expect(await prisma.relationship.findUniqueOrThrow({ where: { connectionId: revealedConnectionId } })).toMatchObject({
      userAId, userBId, relationshipType: "COLLABORATION", introductionReason: "Explore an education product validation sprint together.",
    });
    expect(await prisma.analyticsEvent.count({ where: { type: "CONNECTION_CREATED", metadata: { path: ["connectionId"], equals: revealedConnectionId } } })).toBe(2);
    expect(await prisma.reputationSignal.count({ where: { type: "SUCCESSFUL_CONNECTION", referenceId: revealedConnectionId } })).toBe(2);
    expect(await prisma.referral.count({ where: { recipientId: { in: [initiator.id, recipient.id] }, status: "REWARDED", rewardType: "EXTRA_DISCOVERIES", rewardedAt: { not: null } } })).toBe(2);
    expect(await prisma.match.findUniqueOrThrow({ where: { id: match.id } })).toMatchObject({ status: "ACCEPTED", acceptedAt: expect.any(Date) });
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: introduction.id } })).toMatchObject({ status: "REVEALED", terminalAt: null });
    await expect(messaging.consentToIdentityReveal(initiator.id, accepted.conversationId!)).resolves.toEqual({ consented: true, revealed: true });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } })).identityRevealedAt).toEqual(stored.identityRevealedAt);
    expect(await prisma.analyticsEvent.count({ where: { type: "CONNECTION_CREATED", metadata: { path: ["connectionId"], equals: revealedConnectionId } } })).toBe(2);
    expect(await prisma.reputationSignal.count({ where: { type: "SUCCESSFUL_CONNECTION", referenceId: revealedConnectionId } })).toBe(2);

    await prisma.profileFieldPrivacy.createMany({ data: [
      { userId: recipient.id, field: "name", visibility: "PRIVATE" },
      { userId: recipient.id, field: "avatarUrl", visibility: "PRIVATE" },
      { userId: recipient.id, field: "headline", visibility: "MATCHING_ONLY" },
    ] });
    const revealedView = await messaging.getConversation(initiator.id, accepted.conversationId!);
    const peer = revealedView.participants.find((participant) => !participant.isViewer);
    expect(peer && "user" in peer ? Object.keys(peer.user ?? {}).sort() : []).toEqual(["avatarUrl", "headline", "id", "name"].sort());
    expect(peer && "user" in peer ? peer.user : null).toEqual({ id: recipient.id, name: "Kinlume member", avatarUrl: null, headline: null });
    const postReveal = await messaging.sendMessage(initiator.id, accepted.conversationId!, { body: "Email me at allowed-after-reveal@example.com", clientMutationId: crypto.randomUUID() });
    await expect(messaging.editMessage(initiator.id, postReveal.id, "Call +91 98765 43210 after reveal")).resolves.toMatchObject({ body: "Call +91 98765 43210 after reveal" });
  }, 30_000);

  it("ends the linked connection after reveal while retaining relationship history", async () => {
    const { initiator, recipient, introduction } = await pendingPair();
    const accepted = await anonymous.acceptAnonymousIntroduction(recipient.id, introduction.id);
    await messaging.consentToIdentityReveal(initiator.id, accepted.conversationId!);
    await messaging.consentToIdentityReveal(recipient.id, accepted.conversationId!);
    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } });
    await messaging.endAnonymousConversation(initiator.id, accepted.conversationId!);
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: conversation.connectionId! } })).toMatchObject({ status: "ENDED", endedAt: expect.any(Date) });
    expect(await prisma.relationship.count({ where: { connectionId: conversation.connectionId! } })).toBe(1);
  });

  it("never reuses an unrelated historical connection or conversation during reveal", async () => {
    const pair = await pendingPair();
    const accepted = await anonymous.acceptAnonymousIntroduction(pair.recipient.id, pair.introduction.id);
    const [userAId, userBId] = [pair.initiator.id, pair.recipient.id].sort() as [string, string];
    const unrelated = await prisma.connection.create({ data: {
      userAId, userBId, status: "ENDED", relationshipType: "COLLABORATION", introduction: "Unrelated history",
      relationship: { create: { userAId, userBId, relationshipType: "COLLABORATION", introductionReason: "Unrelated history" } },
      conversation: { create: { kind: "DIRECT", status: "ARCHIVED", participants: { create: [{ userId: userAId }, { userId: userBId }] } } },
    }, include: { conversation: true } });
    await messaging.consentToIdentityReveal(pair.initiator.id, accepted.conversationId!);
    await expect(messaging.consentToIdentityReveal(pair.recipient.id, accepted.conversationId!)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } })).toMatchObject({ identityRevealedAt: null, connectionId: null });
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: unrelated.id } })).toMatchObject({ status: "ENDED" });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: unrelated.conversation!.id } })).toMatchObject({ connectionId: unrelated.id, status: "ARCHIVED" });
  });

  it("fails the first reveal closed when an unrelated active connection is pre-attached to the accepted thread", async () => {
    const pair = await pendingPair();
    const inviter = await createPerson();
    await prisma.referral.create({ data: { inviterId: inviter.id, recipientId: pair.initiator.id, code: inviter.referralCode, status: "ONBOARDED", onboardedAt: new Date() } });
    const accepted = await anonymous.acceptAnonymousIntroduction(pair.recipient.id, pair.introduction.id);
    await messaging.consentToIdentityReveal(pair.initiator.id, accepted.conversationId!);
    const [userAId, userBId] = [pair.initiator.id, pair.recipient.id].sort() as [string, string];
    const unrelated = await prisma.connection.create({ data: {
      userAId, userBId, status: "ACTIVE", relationshipType: "MENTORSHIP", introduction: "Unrelated injected purpose",
      relationship: { create: { userAId, userBId, relationshipType: "MENTORSHIP", introductionReason: "Unrelated injected context" } },
    } });
    await prisma.conversation.update({ where: { id: accepted.conversationId! }, data: { connectionId: unrelated.id } });

    await expect(messaging.consentToIdentityReveal(pair.recipient.id, accepted.conversationId!)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } })).toMatchObject({ identityRevealedAt: null, connectionId: unrelated.id, anonymousExpiresAt: expect.any(Date) });
    expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: pair.introduction.id } })).toMatchObject({ status: "ACCEPTED" });
    expect(await prisma.match.findUniqueOrThrow({ where: { id: pair.match.id } })).toMatchObject({ status: "VIEWED", acceptedAt: null });
    expect(await prisma.analyticsEvent.count({ where: { type: "CONNECTION_CREATED", metadata: { path: ["connectionId"], equals: unrelated.id } } })).toBe(0);
    expect(await prisma.reputationSignal.count({ where: { type: "SUCCESSFUL_CONNECTION", referenceId: unrelated.id } })).toBe(0);
    expect(await prisma.referral.findFirstOrThrow({ where: { recipientId: pair.initiator.id } })).toMatchObject({ status: "ONBOARDED", rewardedAt: null });
  });

  it("keeps unrevealed legacy history readable but all mutations and reveal closed", async () => {
    const first = await createPerson(); const second = await createPerson();
    const legacy = await prisma.conversation.create({ data: { kind: "ANONYMOUS", status: "ACTIVE", title: "Legacy context", anonymousExpiresAt: new Date(Date.now() + 5 * 60_000), participants: { create: [{ userId: first.id, anonymousLabel: "Aurora" }, { userId: second.id, anonymousLabel: "Comet" }] }, messages: { create: { senderId: first.id, body: "Legacy message", sanitizedBody: "Legacy message" } } } });
    await expect(messaging.getConversation(first.id, legacy.id)).resolves.toMatchObject({ id: legacy.id });
    await expect(messaging.listMessages(first.id, legacy.id, 20)).resolves.toMatchObject({ messages: [expect.objectContaining({ body: "Legacy message" })] });
    await expect(messaging.sendMessage(first.id, legacy.id, { body: "New message", clientMutationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
    const legacyMessage = await prisma.message.findFirstOrThrow({ where: { conversationId: legacy.id } });
    await expect(messaging.editMessage(first.id, legacyMessage.id, "Edited message")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.deleteMessage(first.id, legacyMessage.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.reactToMessage(first.id, legacyMessage.id, "👍")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.setTyping(first.id, legacy.id, true)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(messaging.consentToIdentityReveal(first.id, legacy.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.connection.count({ where: { OR: [{ userAId: first.id, userBId: second.id }, { userAId: second.id, userBId: first.id }] } })).toBe(0);
  });

  it("allows either participant to end or block a valid two-person unrevealed legacy thread", async () => {
    const ender = await createPerson(); const endPeer = await createPerson();
    const ending = await prisma.conversation.create({ data: {
      kind: "ANONYMOUS",
      status: "ACTIVE",
      anonymousExpiresAt: new Date(Date.now() + 5 * 60_000),
      participants: { create: [{ userId: ender.id, anonymousLabel: "Aurora" }, { userId: endPeer.id, anonymousLabel: "Comet" }] },
    } });

    await expect(messaging.endAnonymousConversation(ender.id, ending.id)).resolves.toEqual({ ended: true });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: ending.id } })).toMatchObject({ status: "ENDED", connectionId: null });
    expect(await prisma.relationship.count({ where: { OR: [{ userAId: ender.id, userBId: endPeer.id }, { userAId: endPeer.id, userBId: ender.id }] } })).toBe(0);

    const blocker = await createPerson(); const blocked = await createPerson();
    const blocking = await prisma.conversation.create({ data: {
      kind: "ANONYMOUS",
      status: "ACTIVE",
      anonymousExpiresAt: new Date(Date.now() + 5 * 60_000),
      participants: { create: [{ userId: blocker.id, anonymousLabel: "Aurora" }, { userId: blocked.id, anonymousLabel: "Comet" }] },
    } });

    await expect(moderation.blockConversationPeer(blocker.id, blocking.id, "End this legacy contact")).resolves.toEqual({ blocked: true });
    expect(await prisma.block.findUniqueOrThrow({ where: { blockerId_blockedId: { blockerId: blocker.id, blockedId: blocked.id } } })).toMatchObject({ reason: "End this legacy contact" });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: blocking.id } })).toMatchObject({ status: "ENDED", connectionId: null });
    expect(await prisma.conversationParticipant.findUniqueOrThrow({ where: { conversationId_userId: { conversationId: blocking.id, userId: blocker.id } } })).toMatchObject({ status: "BLOCKED", leftAt: expect.any(Date) });
    expect(await prisma.connection.count({ where: { OR: [{ userAId: blocker.id, userBId: blocked.id }, { userAId: blocked.id, userBId: blocker.id }] } })).toBe(0);
  });

  it("links exactly one eligible revealed legacy thread on identified acceptance and fails closed on ambiguity", async () => {
    const first = await createPerson(); const second = await createPerson();
    const legacy = await prisma.conversation.create({ data: {
      kind: "ANONYMOUS", status: "ACTIVE", identityRevealedAt: new Date(), anonymousExpiresAt: new Date(Date.now() + 5 * 60_000),
      participants: { create: [{ userId: first.id, anonymousLabel: "Aurora" }, { userId: second.id, anonymousLabel: "Comet" }] },
    } });
    const request = await connections.createConnectionRequest(first.id, identifiedInput(second.id));
    const connected = await connections.acceptConnectionRequest(second.id, request.id);
    expect(connected.conversation?.id).toBe(legacy.id);
    expect(await prisma.conversation.count({ where: { connectionId: connected.id } })).toBe(1);

    const terminalFirst = await createPerson(); const terminalSecond = await createPerson();
    const terminalLegacy = await prisma.conversation.create({ data: {
      kind: "ANONYMOUS", status: "ENDED", identityRevealedAt: new Date(), anonymousExpiresAt: new Date(Date.now() - 60_000),
      participants: { create: [{ userId: terminalFirst.id }, { userId: terminalSecond.id }] },
    } });
    const terminalRequest = await connections.createConnectionRequest(terminalFirst.id, identifiedInput(terminalSecond.id));
    const terminalConnection = await connections.acceptConnectionRequest(terminalSecond.id, terminalRequest.id);
    expect(Object.keys(terminalConnection).sort()).toEqual(["connectedAt", "conversation", "id", "introduction", "person", "relationshipType", "viewerFeedback"]);
    expect(terminalConnection.viewerFeedback).toBeNull();
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: terminalConnection.conversation!.id } })).toMatchObject({ kind: "DIRECT", status: "ACTIVE" });
    expect(terminalConnection.conversation?.id).not.toBe(terminalLegacy.id);
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: terminalLegacy.id } })).toMatchObject({ status: "ENDED", connectionId: null });

    const ambiguousFirst = await createPerson(); const ambiguousSecond = await createPerson(); const extra = await createPerson();
    const ambiguousRequest = await connections.createConnectionRequest(ambiguousFirst.id, identifiedInput(ambiguousSecond.id));
    await prisma.conversation.create({ data: {
      kind: "ANONYMOUS", status: "ACTIVE", identityRevealedAt: new Date(), anonymousExpiresAt: new Date(Date.now() + 5 * 60_000),
      participants: { create: [{ userId: ambiguousFirst.id }, { userId: ambiguousSecond.id }, { userId: extra.id }] },
    } });
    await expect(connections.acceptConnectionRequest(ambiguousSecond.id, ambiguousRequest.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.connectionRequest.findUniqueOrThrow({ where: { id: ambiguousRequest.id } })).toMatchObject({ status: "PENDING" });

    const duplicateFirst = await createPerson(); const duplicateSecond = await createPerson();
    const duplicateRequest = await connections.createConnectionRequest(duplicateFirst.id, identifiedInput(duplicateSecond.id));
    for (let index = 0; index < 2; index += 1) await prisma.conversation.create({ data: {
      kind: "ANONYMOUS", status: "ACTIVE", identityRevealedAt: new Date(), anonymousExpiresAt: new Date(Date.now() + 5 * 60_000),
      participants: { create: [{ userId: duplicateFirst.id }, { userId: duplicateSecond.id }] },
    } });
    await expect(connections.acceptConnectionRequest(duplicateSecond.id, duplicateRequest.id)).rejects.toMatchObject({ code: "CONFLICT" });
  }, 30_000);

  it("normalizes legacy expiry before identified bypass and enforces the persisted 30-day cooldown in both directions", async () => {
    const expiredFirst = await createPerson(); const expiredSecond = await createPerson();
    const oldExpiry = new Date(Date.now() - 31 * 24 * 60 * 60_000);
    const expiredRevealed = await prisma.conversation.create({ data: {
      kind: "ANONYMOUS", status: "ACTIVE", identityRevealedAt: new Date(Date.now() - 32 * 24 * 60 * 60_000), anonymousExpiresAt: oldExpiry,
      participants: { create: [{ userId: expiredFirst.id }, { userId: expiredSecond.id }] },
    } });
    await expect(connections.createConnectionRequest(expiredSecond.id, identifiedInput(expiredFirst.id))).resolves.toMatchObject({ status: "PENDING" });
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: expiredRevealed.id } })).toMatchObject({ status: "ENDED" });
    const revealedExpiryEvents = await prisma.engagementEvent.findMany({ where: {
      eventType: "ANONYMOUS_CONVERSATION_UPDATED",
      sourceId: expiredRevealed.id,
      idempotencyKey: { startsWith: "anonymous.introduction.conversation.expired:" },
    } });
    expect(revealedExpiryEvents).toHaveLength(2);
    for (const event of revealedExpiryEvents) expect(event).toMatchObject({ actorId: null, payload: { conversationId: expiredRevealed.id } });

    for (const reverse of [false, true]) {
      const first = await createPerson(); const second = await createPerson();
      const recentExpiry = new Date(Date.now() - 60_000);
      const legacy = await prisma.conversation.create({ data: {
        kind: "ANONYMOUS", status: "ACTIVE", anonymousExpiresAt: recentExpiry,
        participants: { create: [{ userId: first.id }, { userId: second.id }] },
      } });
      await expect(connections.createConnectionRequest(reverse ? second.id : first.id, identifiedInput(reverse ? first.id : second.id))).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await prisma.conversation.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ status: "ENDED" });
      expect(await prisma.engagementEvent.count({ where: {
        eventType: "ANONYMOUS_CONVERSATION_UPDATED",
        sourceId: legacy.id,
        idempotencyKey: { startsWith: "anonymous.introduction.conversation.expired:" },
      } })).toBe(2);
    }
  }, 30_000);

  it("reports an empty two-person anonymous conversation and rejects outsider or ambiguous conversation reports", async () => {
    const first = await createPerson(); const second = await createPerson(); const outsider = await createPerson();
    const conversation = await prisma.conversation.create({ data: { kind: "ANONYMOUS", participants: { create: [{ userId: first.id, anonymousLabel: "Aurora" }, { userId: second.id, anonymousLabel: "Comet" }] } } });
    await expect(moderation.createReport(first.id, { targetType: "CONVERSATION", targetId: conversation.id, reason: "OTHER" })).resolves.toEqual({ id: expect.any(String), status: "OPEN", createdAt: expect.any(Date) });
    await expect(moderation.createReport(outsider.id, { targetType: "CONVERSATION", targetId: conversation.id, reason: "OTHER" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.conversationParticipant.create({ data: { conversationId: conversation.id, userId: outsider.id } });
    await expect(moderation.createReport(first.id, { targetType: "CONVERSATION", targetId: conversation.id, reason: "OTHER" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lets either participant report accepted pre-reveal lifecycles and block after acceptance without exposing the peer", async () => {
    for (const reporterIsInitiator of [true, false]) {
      const pair = await pendingPair();
      const reporterId = reporterIsInitiator ? pair.initiator.id : pair.recipient.id;
      await expect(moderation.createReport(reporterId, { targetType: "ANONYMOUS_INTRODUCTION", targetId: pair.introduction.id, reason: "OTHER" })).resolves.toEqual({ id: expect.any(String), status: "OPEN", createdAt: expect.any(Date) });
      expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: pair.introduction.id } })).toMatchObject({ status: "ENDED" });
    }

    for (const reporterIsInitiator of [true, false]) {
      const pair = await pendingPair();
      const accepted = await anonymous.acceptAnonymousIntroduction(pair.recipient.id, pair.introduction.id);
      const reporterId = reporterIsInitiator ? pair.initiator.id : pair.recipient.id;
      const receipt = await moderation.createReport(reporterId, { targetType: "CONVERSATION", targetId: accepted.conversationId!, reason: "UNSAFE_BEHAVIOR", details: "Unsafe interaction" });
      expect(Object.keys(receipt).sort()).toEqual(["createdAt", "id", "status"]);
      expect(await prisma.anonymousIntroduction.findUniqueOrThrow({ where: { id: pair.introduction.id } })).toMatchObject({ status: "ENDED", terminalAt: expect.any(Date) });
      expect(await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } })).toMatchObject({ status: "ENDED" });
    }

    for (const blockerIsInitiator of [true, false]) {
      const pair = await pendingPair();
      const accepted = await anonymous.acceptAnonymousIntroduction(pair.recipient.id, pair.introduction.id);
      const blockerId = blockerIsInitiator ? pair.initiator.id : pair.recipient.id;
      const blocked = await anonymous.blockAnonymousIntroduction(blockerId, pair.introduction.id, "No further contact");
      expect(blocked).toMatchObject({ id: pair.introduction.id, status: "BLOCKED" });
      expect(blocked).not.toHaveProperty("recipientId");
      expect(await prisma.conversation.findUniqueOrThrow({ where: { id: accepted.conversationId! } })).toMatchObject({ status: "ENDED" });
      const peerId = blockerIsInitiator ? pair.recipient.id : pair.initiator.id;
      const historicalView = await messaging.getConversation(peerId, accepted.conversationId!);
      expect(JSON.stringify(historicalView)).not.toContain("BLOCKED");
      expect(historicalView.participants.every((participant) => !Object.prototype.hasOwnProperty.call(participant, "status"))).toBe(true);
    }
  }, 30_000);
});
