import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl && !["/nexus_test", "/nexus_e2e"].includes(new URL(testDatabaseUrl).pathname)) throw new Error("Use a disposable nexus_test or nexus_e2e database.");
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("Kinlume integrated core flow", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let auth: typeof import("@/server/services/auth-service");
  let launch: typeof import("@/server/services/launch-access-service");
  let sessions: typeof import("@/lib/auth/session");
  let profiles: typeof import("@/server/services/profile-service");
  let connections: typeof import("@/server/services/connection-service");
  let messaging: typeof import("@/server/services/messaging-service");
  let opportunities: typeof import("@/server/services/opportunity-service");
  let moderation: typeof import("@/server/services/moderation-service");
  let admin: typeof import("@/server/services/admin-service");
  let firstUserId: string;
  let secondUserId: string;
  let outsiderId: string;
  let privateCandidateId: string;
  let declinedCandidateId: string;
  let conversationId: string;
  let connectionId: string;
  let firstSessionToken: string;
  const suffix = crypto.randomUUID().slice(0, 10);
  const password = "NexusTest1234";
  const graphLabel = `Integration ${suffix}`;
  const applicationOrigin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;
  const legalInput = { adultConfirmed: true as const, termsVersion: CURRENT_LEGAL_DOCUMENTS.TERMS.version, privacyVersion: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version };
  const legalEvidence = (acceptedAt = new Date()) => ({ acceptedAt, ipHash: null, userAgentHash: null, evidenceFormatVersion: 1, evidenceKeyVersion: 1 });
  let launchSequence = 0;

  const registerInvited = async (input: { email: string; password: string; firstName: string; lastName: string }) => {
    const acceptedAt = new Date();
    const createdAt = new Date(acceptedAt.getTime() - 60_000);
    const cohort = await prisma.launchCohort.create({ data: {
      name: `Core ${suffix} ${launchSequence++}`,
      capacity: 1,
      startsAt: createdAt,
      endsAt: new Date(acceptedAt.getTime() + 60 * 60_000),
      createdAt,
    } });
    const invitationCode = launch.generateLaunchInvitationCode();
    await prisma.launchInvitation.create({ data: {
      cohortId: cohort.id,
      codeHash: launch.digestLaunchInvitationCode(invitationCode),
      expiresAt: new Date(acceptedAt.getTime() + 60 * 60_000),
      createdAt,
    } });
    return auth.registerUser({ ...input, invitationCode, ...legalInput }, legalEvidence(acceptedAt));
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "integration-only-secret-with-more-than-32-characters";
    ({ prisma } = await import("@/lib/db/prisma"));
    auth = await import("@/server/services/auth-service");
    launch = await import("@/server/services/launch-access-service");
    sessions = await import("@/lib/auth/session");
    profiles = await import("@/server/services/profile-service");
    connections = await import("@/server/services/connection-service");
    messaging = await import("@/server/services/messaging-service");
    opportunities = await import("@/server/services/opportunity-service");
    moderation = await import("@/server/services/moderation-service");
    admin = await import("@/server/services/admin-service");
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.launchCohort.updateMany({ where: { name: { startsWith: `Core ${suffix}` }, closedAt: null }, data: { closedAt: new Date() } });
    if (firstUserId || secondUserId || outsiderId || privateCandidateId || declinedCandidateId) {
      const userIds = [firstUserId, secondUserId, outsiderId, privateCandidateId, declinedCandidateId].filter(Boolean);
      const jobs = await prisma.emailJob.findMany({
        where: { OR: [{ recipientUserId: { in: userIds } }, { requestedByUserId: { in: userIds } }] },
        select: { id: true },
      });
      const jobIds = jobs.map(({ id }) => id);
      if (jobIds.length) {
        await prisma.emailDispatch.deleteMany({ where: { items: { some: { emailJobId: { in: jobIds } } } } });
        await prisma.emailJob.deleteMany({ where: { id: { in: jobIds } } });
      }
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await Promise.all([
      prisma.goal.deleteMany({ where: { name: { contains: suffix } } }),
      prisma.skill.deleteMany({ where: { name: { contains: suffix } } }),
      prisma.interest.deleteMany({ where: { name: { contains: suffix } } }),
      prisma.need.deleteMany({ where: { name: { contains: suffix } } }),
      prisma.offer.deleteMany({ where: { name: { contains: suffix } } }),
    ]);
    await prisma.$disconnect();
  }, 30_000);

  it("registers, verifies, authenticates, persists a session, and completes onboarding", async () => {
    const first = await registerInvited({
      email: `integration-founder-${suffix}@nexus.test`,
      password,
      firstName: "Integration",
      lastName: "Founder",
    });
    const second = await registerInvited({
      email: `integration-designer-${suffix}@nexus.test`,
      password,
      firstName: "Integration",
      lastName: "Designer",
    });
    const outsider = await registerInvited({
      email: `integration-outsider-${suffix}@nexus.test`,
      password,
      firstName: "Integration",
      lastName: "Outsider",
    });
    firstUserId = first.user.id;
    secondUserId = second.user.id;
    outsiderId = outsider.user.id;

    expect(await auth.authenticateUser(first.user.email, password)).toMatchObject({ id: firstUserId });
    expect(first.developmentVerificationToken).toBeTruthy();
    await Promise.all([
      auth.verifyEmail(first.developmentVerificationToken!),
      auth.verifyEmail(second.developmentVerificationToken!),
      auth.verifyEmail(outsider.developmentVerificationToken!),
    ]);

    const token = await sessions.createSessionToken({ userId: firstUserId, role: "USER", emailVerified: true, onboardingCompleted: false });
    firstSessionToken = token;
    await sessions.persistSession(firstUserId, token);
    expect(await sessions.resolveSessionToken(token)).toMatchObject({ userId: firstUserId, emailVerified: true, onboardingCompleted: false });

    const onboardingInput = (role: "Founder" | "Designer") => ({
      freeForm: `I am a ${role} building ${graphLabel}`,
      profile: { headline: `${role} for ${graphLabel}`, city: "Bengaluru", country: "India", countryCode: "IN" },
      goals: [{ name: `Build ${graphLabel}`, description: "Launch a useful product", visibility: "MATCHING_ONLY" as const }],
      skills: [{ name: `${role} skill ${suffix}`, proficiency: "ADVANCED" as const, visibility: "PUBLIC" as const }],
      interests: [{ name: `AI ${suffix}`, visibility: "PUBLIC" as const }],
      needs: [{ name: role === "Founder" ? `Design skill ${suffix}` : `Founder skill ${suffix}`, visibility: "MATCHING_ONLY" as const }],
      offers: [{ name: `${role} skill ${suffix}`, visibility: "PUBLIC" as const }],
      intents: [{ name: `Collaboration ${suffix}`, relationshipType: "COLLABORATION" as const, visibility: "MATCHING_ONLY" as const }],
      preferences: { relationshipTypes: ["COLLABORATION" as const], communicationModes: ["TEXT" as const], anonymousIntroductions: true },
      fieldPrivacy: { bio: "PRIVATE" as const, location: "MATCHING_ONLY" as const },
    });
    await profiles.completeOnboarding(firstUserId, onboardingInput("Founder"));
    await profiles.completeOnboarding(secondUserId, onboardingInput("Designer"));
    await profiles.completeOnboarding(outsiderId, { ...onboardingInput("Founder"), freeForm: undefined });
    expect((await profiles.getOwnProfile(firstUserId)).onboardingCompleted).toBe(true);
    expect(await sessions.resolveSessionToken(token)).toMatchObject({ onboardingCompleted: true });
    const { stableSlug } = await import("@/lib/text/slug");
    expect(stableSlug("人工知能", "skill")).toMatch(/^skill-[a-f0-9]{12}$/);
    expect(stableSlug("人工知能", "skill")).toBe(stableSlug("人工知能", "skill"));
  }, 60_000);

  it("throttles repeated password failures without locking out a valid login", async () => {
    const { NextRequest } = await import("next/server");
    const { POST } = await import("@/app/api/auth/login/route");
    const { clearRateLimitsForTests, rateLimitSubjectKey } = await import("@/lib/security/rate-limit");
    const { resetEnvForTests } = await import("@/lib/config/env");
    const email = `integration-founder-${suffix}@nexus.test`;
    const origin = new URL(applicationOrigin);
    const request = (attempt: number, suppliedPassword: string) => new NextRequest(new URL("/api/auth/login", origin), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: applicationOrigin,
        "x-forwarded-for": `198.51.100.${attempt}`,
        "x-real-ip": `198.51.100.${attempt}`,
        "x-forwarded-host": origin.host,
        "x-forwarded-proto": origin.protocol.slice(0, -1),
        "x-request-id": crypto.randomUUID(),
      },
      body: JSON.stringify({ email, password: suppliedPassword }),
    });

    const fixtureKeys = [
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 200].map((attempt) => `auth-login:198.51.100.${attempt}`),
      rateLimitSubjectKey("auth-login-failure-account", email),
    ].map((key) => createHash("sha256").update(key).digest("hex"));
    vi.stubEnv("TRUST_PROXY_MODE", "single");
    resetEnvForTests();
    clearRateLimitsForTests();
    await prisma.rateLimitBucket.deleteMany({ where: { key: { in: fixtureKeys } } });
    try {
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        expect((await POST(request(attempt, "DefinitelyWrong123"), { params: Promise.resolve({}) })).status).toBe(401);
      }
      expect((await POST(request(9, "DefinitelyWrong123"), { params: Promise.resolve({}) })).status).toBe(429);

      const validResponse = await POST(request(200, password), { params: Promise.resolve({}) });
      expect(validResponse.status).toBe(200);
      expect(validResponse.headers.get("set-cookie")).toContain("nexus_session=");
    } finally {
      await prisma.rateLimitBucket.deleteMany({ where: { key: { in: fixtureKeys } } });
      clearRateLimitsForTests();
      vi.unstubAllEnvs();
      resetEnvForTests();
    }
  }, 30_000);

  it("accepts a connection into an empty conversation, then edits and sends the AI introduction", async () => {
    const request = await connections.createConnectionRequest(firstUserId, {
      receiverId: secondUserId,
      relationshipType: "COLLABORATION",
      reason: "We have complementary product and engineering goals.",
      message: "Would you like to compare what we are building?",
    });
    const connection = await connections.acceptConnectionRequest(secondUserId, request.id);
    expect(Object.keys(connection).sort()).toEqual(["connectedAt", "conversation", "id", "introduction", "person", "relationshipType", "viewerFeedback"]);
    expect(connection.person.id).toBe(firstUserId);
    expect(connection.viewerFeedback).toBeNull();
    connectionId = connection.id;
    conversationId = connection.conversation!.id;
    expect(await prisma.message.count({ where: { conversationId } })).toBe(0);

    const edited = "Integration Founder, meet Integration Designer. You both care about building a useful product together.";
    expect(await connections.updateIntroductionDraft(firstUserId, connectionId, edited)).toMatchObject({ sent: false });
    const sent = await connections.sendIntroduction(firstUserId, connectionId, edited);
    expect(sent.type).toBe("INTRODUCTION");
    await expect(connections.sendIntroduction(firstUserId, connectionId, edited)).rejects.toMatchObject({ code: "CONFLICT" });
  }, 30_000);

  it("supplements recommendations without overwriting a curated existing match", async () => {
    const { generateMatches, listMatches } = await import("@/server/services/matching-service");
    const now = new Date();
    const recommendationDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const curated = await prisma.match.upsert({
      where: { userId_candidateId_recommendationDate: { userId: firstUserId, candidateId: outsiderId, recommendationDate } },
      create: { userId: firstUserId, candidateId: outsiderId, score: 93, breakdown: { curated: true }, explanation: "Curated integration explanation", algorithmVersion: "curated-test-v1", recommendationDate, status: "SHOWN", shownAt: new Date() },
      update: { score: 93, explanation: "Curated integration explanation", algorithmVersion: "curated-test-v1" },
    });
    await listMatches(firstUserId, 10);
    expect(await prisma.match.findUnique({ where: { id: curated.id }, select: { score: true, explanation: true, algorithmVersion: true } })).toEqual({ score: 93, explanation: "Curated integration explanation", algorithmVersion: "curated-test-v1" });

    const declinedCandidate = await registerInvited({ email: `integration-declined-${suffix}@nexus.test`, password, firstName: "Declined", lastName: "Candidate" });
    declinedCandidateId = declinedCandidate.user.id;
    await auth.verifyEmail(declinedCandidate.developmentVerificationToken!);
    await prisma.user.update({ where: { id: declinedCandidateId }, data: { onboardingCompleted: true, onboardingCompletedAt: new Date() } });
    const declined = await prisma.match.create({ data: { userId: firstUserId, candidateId: declinedCandidateId, score: 88, breakdown: { prior: true }, explanation: "Previously declined", algorithmVersion: "declined-test-v1", recommendationDate, status: "DECLINED", declinedAt: new Date() } });
    expect((await generateMatches(firstUserId, 200)).some(({ candidate }) => candidate.id === declinedCandidateId)).toBe(false);
    expect(await prisma.match.findUnique({ where: { id: declined.id }, select: { status: true, score: true, explanation: true } })).toEqual({ status: "DECLINED", score: 88, explanation: "Previously declined" });
  }, 30_000);

  it("authorizes participants for messages and rejects an outsider", async () => {
    const clientMutationId = crypto.randomUUID();
    const message = await messaging.sendMessage(secondUserId, conversationId, { body: "A real authorized integration message.", clientMutationId });
    expect(message.senderId).toBe(secondUserId);
    await expect(messaging.sendMessage(secondUserId, conversationId, { body: "A real authorized integration message.", clientMutationId })).resolves.toMatchObject({ id: message.id });
    await expect(messaging.sendMessage(secondUserId, conversationId, { body: "Different content must not reuse the operation ID.", clientMutationId })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.message.count({ where: { conversationId, senderId: secondUserId, clientMutationId } })).toBe(1);
    expect(await prisma.engagementEvent.count({ where: { idempotencyKey: { contains: clientMutationId } } })).toBe(2);
    const thread = await messaging.listMessages(firstUserId, conversationId, 20);
    expect(thread.messages.some(({ body }) => body.includes("authorized integration"))).toBe(true);
    await expect(messaging.listMessages(outsiderId, conversationId, 20)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps create idempotency stable after edits and privacy-preserving deletion", async () => {
    const clientMutationId = crypto.randomUUID();
    const originalBody = "An immutable create request whose visible body may change.";
    const created = await messaging.sendMessage(firstUserId, conversationId, { body: originalBody, clientMutationId });
    expect(created).not.toHaveProperty("creationInputDigest");

    await messaging.editMessage(firstUserId, created.id, "A later visible edit.");
    const afterEdit = await messaging.sendMessage(firstUserId, conversationId, { body: originalBody, clientMutationId });
    expect(afterEdit).toMatchObject({ id: created.id, body: "A later visible edit." });
    expect(afterEdit).not.toHaveProperty("creationInputDigest");

    await messaging.deleteMessage(firstUserId, created.id);
    const afterDelete = await messaging.sendMessage(firstUserId, conversationId, { body: originalBody, clientMutationId });
    expect(afterDelete).toMatchObject({ id: created.id, body: "", deletedAt: expect.any(Date) });
    expect(afterDelete).not.toHaveProperty("creationInputDigest");
    await expect(messaging.sendMessage(firstUserId, conversationId, { body: "A different create request.", clientMutationId })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.message.count({ where: { conversationId, senderId: firstUserId, clientMutationId } })).toBe(1);
  });

  it("edits and deletes only accessible owned text, updates previews, and preserves history across deleted cursors", async () => {
    const oldest = await messaging.sendMessage(firstUserId, conversationId, { body: "Older message retained in history.", clientMutationId: crypto.randomUUID() });
    const boundary = await messaging.sendMessage(firstUserId, conversationId, { body: "Message at a history page boundary.", clientMutationId: crypto.randomUUID() });
    const newest = await messaging.sendMessage(firstUserId, conversationId, { body: "Newest message to revise.", clientMutationId: crypto.randomUUID() });
    const firstPage = await messaging.listMessages(secondUserId, conversationId, 2);
    expect(firstPage.messages.map(({ id }) => id)).toEqual([boundary.id, newest.id]);
    expect(firstPage.nextCursor).toBe(boundary.id);
    await expect(messaging.editMessage(secondUserId, newest.id, "Someone else's edit")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(messaging.deleteMessage(outsiderId, newest.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const edited = await messaging.editMessage(firstUserId, newest.id, "<b>Corrected newest message.</b>");
    expect(edited).toMatchObject({ body: "Corrected newest message.", sanitizedBody: "Corrected newest message.", editedAt: expect.any(Date), createdAt: newest.createdAt });
    expect((await messaging.listConversations(secondUserId)).find(({ id }) => id === conversationId)?.lastMessage).toMatchObject({ id: newest.id, body: "Corrected newest message." });
    expect(await prisma.notification.findFirst({ where: { userId: secondUserId, metadata: { path: ["messageId"], equals: newest.id } } })).toMatchObject({ body: "Open the conversation to read it." });
    await messaging.deleteMessage(firstUserId, boundary.id);
    const olderPage = await messaging.listMessages(secondUserId, conversationId, 2, firstPage.nextCursor!);
    expect(olderPage.messages.map(({ id }) => id)).toContain(oldest.id);
    expect(olderPage.messages.map(({ id }) => id)).not.toContain(boundary.id);
    await expect(messaging.editMessage(firstUserId, boundary.id, "Cannot revive a deleted message")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.conversationParticipant.update({ where: { conversationId_userId: { conversationId, userId: firstUserId } }, data: { status: "LEFT" } });
    try {
      await expect(messaging.editMessage(firstUserId, newest.id, "Cannot edit after leaving")).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(messaging.deleteMessage(firstUserId, newest.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await prisma.conversationParticipant.update({ where: { conversationId_userId: { conversationId, userId: firstUserId } }, data: { status: "ACTIVE" } });
    }
    await messaging.deleteMessage(firstUserId, newest.id);
    expect((await messaging.listConversations(secondUserId)).find(({ id }) => id === conversationId)?.lastMessage).toMatchObject({ id: oldest.id });
    expect(await prisma.conversation.findUnique({ where: { id: conversationId } })).toMatchObject({ lastMessageAt: oldest.createdAt });
    expect(await prisma.notification.findFirst({ where: { userId: secondUserId, metadata: { path: ["messageId"], equals: newest.id } } })).toMatchObject({ body: "Open the conversation to read it." });
  });

  it("creates and applies to an opportunity once", async () => {
    const opportunity = await opportunities.createOpportunity(firstUserId, {
      type: "COLLABORATION",
      title: `Integration collaboration ${suffix}`,
      description: "A sufficiently detailed opportunity used to verify a real application transaction.",
      skills: [`Designer skill ${suffix}`],
      remote: true,
      visibility: "PUBLIC",
    });
    const ranked = await opportunities.listOpportunities(secondUserId, { limit: 50 });
    const recommendation = ranked.opportunities.find(({ id }) => id === opportunity.id);
    expect(recommendation?.matchScore).toBeGreaterThanOrEqual(80);
    expect(recommendation?.why.join(" ")).toContain(`Designer skill ${suffix}`);
    const application = await opportunities.applyToOpportunity(secondUserId, opportunity.id, "I can contribute product design experience.");
    expect(application.status).toBe("APPLIED");
    await expect(opportunities.applyToOpportunity(secondUserId, opportunity.id)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("allows matching-only goals to score without returning their label", async () => {
    const candidate = await registerInvited({ email: `integration-private-${suffix}@nexus.test`, password, firstName: "Private", lastName: "Candidate" });
    privateCandidateId = candidate.user.id;
    const { generateMatches, listMatches, viewMatch } = await import("@/server/services/matching-service");
    expect((await generateMatches(firstUserId, 200)).some(({ candidate: person }) => person.id === privateCandidateId)).toBe(false);
    await auth.verifyEmail(candidate.developmentVerificationToken!);
    await prisma.user.update({ where: { id: privateCandidateId }, data: { onboardingCompleted: true, onboardingCompletedAt: new Date() } });
    const privateGoalName = `Secret objective ${suffix}`;
    const goal = await prisma.goal.create({ data: { slug: `secret-${suffix}`, name: privateGoalName, category: "integration" } });
    await prisma.userGoal.createMany({ data: [{ userId: firstUserId, goalId: goal.id, visibility: "MATCHING_ONLY" }, { userId: privateCandidateId, goalId: goal.id, visibility: "MATCHING_ONLY" }] });
    const generated = await generateMatches(firstUserId, 200);
    const match = generated.find(({ candidate: person }) => person.id === privateCandidateId);
    expect(match).toBeTruthy();
    expect(match?.sharedObjective).not.toBe(privateGoalName);
    expect(JSON.stringify(match)).not.toContain(privateGoalName);
    await prisma.match.update({ where: { id: match!.id }, data: { explanation: `You both share ${privateGoalName}.`, sharedObjective: privateGoalName, potentialOutcome: `Collaborate on ${privateGoalName}.` } });
    const listed = (await listMatches(firstUserId, 200)).find(({ id }) => id === match!.id);
    expect(listed).toBeTruthy();
    expect(JSON.stringify(listed)).not.toContain(privateGoalName);
    expect(JSON.stringify(await viewMatch(firstUserId, match!.id))).not.toContain(privateGoalName);
  }, 30_000);

  it("enforces the connection fan-out rate limit at the mutation boundary", async () => {
    const { NextRequest } = await import("next/server");
    const { POST } = await import("@/app/api/connections/route");
    const { clearRateLimitsForTests, enforceRateLimit } = await import("@/lib/security/rate-limit");
    clearRateLimitsForTests();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await enforceRateLimit({ limit: 20, windowMs: 24 * 60 * 60_000, key: `connection-fanout:${firstUserId}` });
    }
    const request = new NextRequest(new URL("/api/connections", applicationOrigin), {
      method: "POST",
      headers: { "content-type": "application/json", origin: applicationOrigin, cookie: `nexus_session=${firstSessionToken}` },
      body: JSON.stringify({ receiverId: outsiderId, relationshipType: "COLLABORATION", reason: "A valid request that should be rate limited before persistence." }),
    });
    const response = await POST(request, { params: Promise.resolve({}) });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    clearRateLimitsForTests();
  });

  it("enforces the viewer-scoped feedback revision rate limit at the mutation boundary", async () => {
    const { NextRequest } = await import("next/server");
    const { POST } = await import("@/app/api/connections/[id]/feedback/route");
    const { clearRateLimitsForTests, enforceRateLimit } = await import("@/lib/security/rate-limit");
    clearRateLimitsForTests();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: `connection-feedback:${firstUserId}` });
    }
    const request = new NextRequest(new URL(`/api/connections/${connectionId}/feedback`, applicationOrigin), {
      method: "POST",
      headers: { "content-type": "application/json", origin: applicationOrigin, cookie: `nexus_session=${firstSessionToken}` },
      body: JSON.stringify({ rating: "USEFUL", reason: "This request must be rejected before persistence." }),
    });
    const response = await POST(request, { params: Promise.resolve({ id: connectionId }) });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    expect(await prisma.connectionFeedback.findUnique({ where: { connectionId_userId: { connectionId, userId: firstUserId } } })).toBeNull();
    clearRateLimitsForTests();
  });

  it("keeps private profile fields hidden, enforces blocks, and rejects moderator privilege escalation", async () => {
    await profiles.updateOwnProfile(secondUserId, { bio: "private integration biography", fieldPrivacy: { bio: "PRIVATE", name: "PRIVATE" } });
    const visible = await profiles.getVisibleProfile(firstUserId, secondUserId);
    expect(visible.profile?.bio).toBeNull();
    expect(visible.profile?.firstName).toBeNull();
    await profiles.updateOwnProfile(outsiderId, { discoverable: false, discoveryMode: "OPTED_OUT" });
    await expect(profiles.getVisibleProfile(firstUserId, outsiderId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await profiles.updateOwnProfile(outsiderId, { discoverable: true, discoveryMode: "VISIBLE" });
    expect(() => admin.assertAdminUserActionAllowed("MODERATOR", "USER", "BAN")).toThrowError(/Only administrators/);
    expect(() => admin.assertAdminUserActionAllowed("MODERATOR", "ADMIN", "WARN")).toThrowError(/equal or higher/);
    expect(() => admin.assertAdminUserActionAllowed("ADMIN", "USER", "BAN")).not.toThrow();
    const { requireVerified } = await import("@/lib/auth/authorization");
    expect(() => requireVerified({ userId: outsiderId, role: "USER", emailVerified: false, onboardingCompleted: true })).toThrowError(/Verify your email/);
    await moderation.blockUser(firstUserId, secondUserId, "Integration privacy verification");
    await expect(profiles.getVisibleProfile(firstUserId, secondUserId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(messaging.listMessages(firstUserId, conversationId, 20)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
