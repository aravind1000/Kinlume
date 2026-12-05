import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { MatchStatus, Visibility } from "@prisma/client";
import { buildMatchEvidence, MATCH_WEIGHTS, scoreMatch } from "@/domain/matching";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const parsed = new URL(testDatabaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error("Matching v2 integration tests require a disposable local nexus_test database.");
  }
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("matching v2 database invariants", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let matching: typeof import("@/server/services/matching-service");
  const userIds: string[] = [];
  const goalIds: string[] = [];
  const skillIds: string[] = [];
  const needIds: string[] = [];
  const label = (prefix: string) => `${prefix}${crypto.randomUUID().replaceAll("-", "")}`;
  const today = () => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    matching = await import("@/server/services/matching-service");
  }, 30_000);

  afterEach(async () => {
    if (!prisma) return;
    // Every target is an ID created by this file. Never reset or seed a shared DB.
    if (userIds.length) {
      await prisma.analyticsEvent.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await Promise.all([
      prisma.goal.deleteMany({ where: { id: { in: goalIds } } }),
      prisma.skill.deleteMany({ where: { id: { in: skillIds } } }),
      prisma.need.deleteMany({ where: { id: { in: needIds } } }),
    ]);
    userIds.length = 0;
    goalIds.length = 0;
    skillIds.length = 0;
    needIds.length = 0;
  }, 30_000);

  afterAll(async () => {
    if (prisma) await prisma.$disconnect();
  });

  async function person() {
    const key = label("member");
    const user = await prisma.user.create({ data: {
      email: `${key}@nexus.test`, referralCode: key,
      emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(),
      profile: { create: { firstName: "Matching", lastName: key } },
      preference: { create: {
        defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", messagingPermission: "REQUESTS",
        remoteOkay: false, relationshipTypes: [], communicationModes: [],
      } },
    } });
    userIds.push(user.id);
    return user.id;
  }

  async function goal(name = label("objective")) {
    const record = await prisma.goal.create({ data: { name, slug: label("goal"), category: "matching-v2-test" } });
    goalIds.push(record.id);
    return record;
  }

  async function skill(name = label("capability")) {
    const record = await prisma.skill.create({ data: { name, slug: label("skill"), category: "matching-v2-test" } });
    skillIds.push(record.id);
    return record;
  }

  async function need(name: string) {
    const record = await prisma.need.create({ data: { name, slug: label("need"), category: "matching-v2-test" } });
    needIds.push(record.id);
    return record;
  }

  async function attachGoal(userId: string, goalId: string, visibility: Visibility = "PUBLIC") {
    return prisma.userGoal.create({ data: { userId, goalId, visibility } });
  }

  async function goalPair() {
    const viewer = await person();
    const candidate = await person();
    const sharedGoal = await goal();
    await Promise.all([attachGoal(viewer, sharedGoal.id), attachGoal(candidate, sharedGoal.id)]);
    return { viewer, candidate, sharedGoal };
  }

  async function storedMatch(userId: string, candidateId: string, status: MatchStatus = "GENERATED", daysAgo = 0) {
    return prisma.match.create({ data: {
      userId, candidateId, score: 99, breakdown: { fixture: true }, explanation: "Historical fixture explanation",
      algorithmVersion: "curated-v2-integration", status,
      recommendationDate: new Date(today().getTime() - daysAgo * 86_400_000),
      ...(status === "ACCEPTED" ? { acceptedAt: new Date() } : {}),
      ...(["SHOWN", "VIEWED", "SAVED", "ACCEPTED"].includes(status) ? { shownAt: new Date() } : {}),
    } });
  }

  async function usage(userId: string) {
    return (await prisma.usageRecord.findUnique({ where: {
      userId_type_windowStart: { userId, type: "DAILY_DISCOVERY", windowStart: today() },
    } }))?.quantity ?? 0;
  }

  it("retrieves only the viewer's saved people without charging discovery or exposing newly private or blocked profiles", async () => {
    const { viewer, candidate } = await goalPair();
    const saved = await storedMatch(viewer, candidate, "SAVED", 2);
    const unsavedCandidate = await person();
    await storedMatch(viewer, unsavedCandidate, "VIEWED");
    await storedMatch(candidate, viewer, "SAVED");
    const beforeUsage = await usage(viewer);
    const beforeCount = await prisma.match.count({ where: { userId: viewer } });
    const collection = await matching.listSavedMatches(viewer, 20);
    expect(collection.matches.map(({ id }) => id)).toEqual([saved.id]);
    expect(collection.matches[0]).toMatchObject({ status: "SAVED", candidateId: candidate });
    expect(await usage(viewer)).toBe(beforeUsage);
    expect(await prisma.match.count({ where: { userId: viewer } })).toBe(beforeCount);
    await prisma.userPreference.update({ where: { userId: candidate }, data: { defaultProfileVisibility: "PRIVATE" } });
    expect((await matching.listSavedMatches(viewer, 20)).matches).toEqual([]);
    await prisma.userPreference.update({ where: { userId: candidate }, data: { defaultProfileVisibility: "PUBLIC" } });
    const block = await prisma.block.create({ data: { blockerId: candidate, blockedId: viewer } });
    expect((await matching.listSavedMatches(viewer, 20)).matches).toEqual([]);
    await matching.setMatchSaved(viewer, saved.id, false);
    await matching.setMatchSaved(viewer, saved.id, false);
    await prisma.block.delete({ where: { id: block.id } });
    expect((await matching.listSavedMatches(viewer, 20)).matches).toEqual([]);
    expect(await usage(viewer)).toBe(beforeUsage);
  });

  it("refreshes saved-card relationship states without leaking requests, charging usage, or reviving hidden peers", async () => {
    const viewer = await person();
    const available = await person();
    const outgoing = await person();
    const incoming = await person();
    const connected = await person();
    await Promise.all([available, outgoing, incoming, connected].map((candidateId) => storedMatch(viewer, candidateId, "SAVED")));
    const privateReason = label("privateRequestReason");
    await prisma.connectionRequest.createMany({ data: [
      { senderId: viewer, receiverId: outgoing, relationshipType: "COLLABORATION", reason: privateReason },
      { senderId: incoming, receiverId: viewer, relationshipType: "COLLABORATION", reason: privateReason },
      // Active connections take precedence over any historical pending row.
      { senderId: viewer, receiverId: connected, relationshipType: "COLLABORATION", reason: privateReason },
    ] });
    const activeConnection = await prisma.connection.create({ data: { userAId: viewer, userBId: connected, relationshipType: "COLLABORATION" } });
    const beforeUsage = await usage(viewer);
    const beforeCount = await prisma.match.count({ where: { userId: viewer } });
    const collection = await matching.listSavedMatches(viewer, 20);
    expect(Object.fromEntries(collection.matches.map(({ candidateId, connectionState }) => [candidateId, connectionState]))).toEqual({
      [available]: "AVAILABLE", [outgoing]: "OUTGOING_PENDING", [incoming]: "INCOMING_PENDING", [connected]: "CONNECTED",
    });
    expect(JSON.stringify(collection)).not.toContain(privateReason);
    for (const match of collection.matches) {
      expect(match).not.toHaveProperty("request");
      expect(match).not.toHaveProperty("connection");
    }
    await prisma.connectionRequest.updateMany({ where: { senderId: incoming, receiverId: viewer }, data: { status: "DECLINED", respondedAt: new Date() } });
    await prisma.connection.update({ where: { id: activeConnection.id }, data: { status: "ENDED", endedAt: new Date() } });
    const refreshed = await matching.listSavedMatches(viewer, 20);
    expect(refreshed.matches.find(({ candidateId }) => candidateId === incoming)?.connectionState).toBe("AVAILABLE");
    expect(refreshed.matches.find(({ candidateId }) => candidateId === connected)?.connectionState).toBe("OUTGOING_PENDING");
    await prisma.userPreference.update({ where: { userId: incoming }, data: { defaultProfileVisibility: "PRIVATE" } });
    await prisma.block.create({ data: { blockerId: outgoing, blockedId: viewer } });
    const filtered = await matching.listSavedMatches(viewer, 20);
    expect(filtered.matches.map(({ candidateId }) => candidateId).sort()).toEqual([available, connected].sort());
    expect(await usage(viewer)).toBe(beforeUsage);
    expect(await prisma.match.count({ where: { userId: viewer } })).toBe(beforeCount);
    expect(await prisma.match.count({ where: { userId: viewer, status: "SAVED" } })).toBe(beforeCount);
  }, 30_000);

  it("ranks mutual help ahead of one-way help and excludes unrelated profiles", async () => {
    const viewer = await person();
    const reciprocal = await person();
    const oneWay = await person();
    const irrelevant = await person();
    const design = await skill();
    const engineering = await skill();
    const designNeed = await need(design.name);
    const engineeringNeed = await need(engineering.name);
    const sharedGoal = await goal();
    const unrelatedGoal = await goal();
    await Promise.all([
      ...[viewer, reciprocal, oneWay].map((userId) => attachGoal(userId, sharedGoal.id)),
      attachGoal(irrelevant, unrelatedGoal.id),
      prisma.userSkill.createMany({ data: [
        { userId: viewer, skillId: engineering.id }, { userId: reciprocal, skillId: design.id }, { userId: oneWay, skillId: design.id },
      ] }),
      prisma.userNeed.createMany({ data: [{ userId: viewer, needId: designNeed.id }, { userId: reciprocal, needId: engineeringNeed.id }] }),
    ]);
    const matches = await matching.generateMatches(viewer, 20);
    const ids = matches.map(({ candidateId }) => candidateId);
    expect(ids).toContain(reciprocal);
    expect(ids).toContain(oneWay);
    expect(ids.indexOf(reciprocal)).toBeLessThan(ids.indexOf(oneWay));
    expect(ids).not.toContain(irrelevant);
    const mutual = matches.find(({ candidateId }) => candidateId === reciprocal)!;
    const unilateral = matches.find(({ candidateId }) => candidateId === oneWay)!;
    expect(mutual.score).toBeGreaterThan(unilateral.score);
    expect(mutual.breakdown.find(({ factor }) => factor === "reciprocity")?.normalizedValue).toBe(1);
    expect(unilateral.breakdown.find(({ factor }) => factor === "reciprocity")?.normalizedValue).toBe(0);
    expect(mutual.algorithmVersion).toBe("deterministic-v4");
  }, 30_000);

  it("supports a single matching-only shared goal without invented fit or leaked labels", async () => {
    const { viewer, candidate, sharedGoal } = await goalPair();
    const otherGoal = await goal();
    await attachGoal(viewer, otherGoal.id);
    await prisma.userGoal.update({ where: { userId_goalId: { userId: candidate, goalId: sharedGoal.id } }, data: { visibility: "MATCHING_ONLY" } });
    const matches = await matching.listMatches(viewer, 20);
    const match = matches.find(({ candidateId }) => candidateId === candidate);
    expect(match).toMatchObject({ score: 22, confidence: 0.22, evidenceCount: 1 });
    expect(match?.candidate.goals).toEqual([]);
    expect(match?.sharedObjective).toBeNull();
    expect(JSON.stringify(match)).not.toContain(sharedGoal.name);
    expect(match?.breakdown.filter(({ weightedPoints }) => weightedPoints > 0).map(({ factor }) => factor))
      .toEqual(["goalCompatibility"]);
  }, 30_000);

  it("retrieves a needed-skill candidate beyond 200 irrelevant earlier accounts", async () => {
    const viewer = await person();
    const capability = await skill();
    const requested = await need(capability.name);
    await prisma.userNeed.create({ data: { userId: viewer, needId: requested.id } });
    const batch = label("noise");
    const noiseIds = Array.from({ length: 205 }, (_, index) => `${batch}-${index.toString().padStart(3, "0")}`);
    await prisma.user.createMany({ data: noiseIds.map((id) => ({
      id, email: `${id}@nexus.test`, referralCode: id, emailVerifiedAt: new Date(),
      onboardingCompleted: true, onboardingCompletedAt: new Date(), createdAt: new Date("2020-01-01T00:00:00Z"),
    })) });
    userIds.push(...noiseIds);
    await prisma.userPreference.createMany({ data: noiseIds.map((userId) => ({ userId, remoteOkay: false })) });
    const candidate = await person();
    await prisma.userSkill.create({ data: { userId: candidate, skillId: capability.id } });
    expect(await prisma.user.count({ where: { id: { in: noiseIds }, createdAt: { lt: new Date("2021-01-01T00:00:00Z") } } })).toBe(205);
    const matches = await matching.listMatches(viewer, 20);
    expect(matches.some(({ candidateId, score }) => candidateId === candidate && score >= 20)).toBe(true);
    expect(matches.some(({ candidateId }) => noiseIds.includes(candidateId))).toBe(false);
  }, 60_000);

  it("rebuilds explanations and breakdown from current privacy without leaking stored arbitrary JSON", async () => {
    const { viewer, candidate, sharedGoal } = await goalPair();
    const capability = await skill();
    const requested = await need(capability.name);
    const city = label("HiddenCity");
    const hiddenName = label("HiddenIdentity");
    await Promise.all([
      prisma.userNeed.create({ data: { userId: viewer, needId: requested.id } }),
      prisma.userSkill.create({ data: { userId: candidate, skillId: capability.id } }),
      ...[viewer, candidate].map((userId) => prisma.profile.update({ where: { userId }, data: { city, country: "India", countryCode: "IN", availability: "Weekends" } })),
    ]);
    await prisma.profile.update({ where: { userId: candidate }, data: { firstName: hiddenName } });
    const stored = await storedMatch(viewer, candidate, "SAVED");
    const secret = `${sharedGoal.name} ${city} ${hiddenName}`;
    await prisma.match.update({ where: { id: stored.id }, data: {
      explanation: secret, sharedObjective: secret, complementaryValue: secret,
      potentialOutcome: secret, suggestedNextStep: secret,
      breakdown: { arbitraryPrivatePayload: { nested: [secret] }, unsafeStoredFactor: secret },
    } });
    const before = await matching.viewMatch(viewer, stored.id);
    expect(before.breakdown.find(({ factor }) => factor === "geography")?.normalizedValue).toBe(1);
    await prisma.userGoal.update({ where: { userId_goalId: { userId: candidate, goalId: sharedGoal.id } }, data: { visibility: "PRIVATE" } });
    await prisma.profileFieldPrivacy.createMany({ data: ["name", "location", "availability"].map((field) => ({ userId: candidate, field, visibility: "PRIVATE" as const })) });
    const listed = (await matching.listMatches(viewer, 20)).find(({ id }) => id === stored.id)!;
    expect(listed).toMatchObject({ score: 20, status: "SAVED", candidate: { name: "Kinlume member", location: null, goals: [] } });
    for (const factor of ["goalCompatibility", "geography", "timingCompatibility"]) {
      expect(listed.breakdown.find((entry) => entry.factor === factor)?.normalizedValue).toBe(0);
    }
    const viewed = await matching.viewMatch(viewer, stored.id);
    for (const response of [listed, viewed]) {
      const serialized = JSON.stringify(response);
      for (const value of [sharedGoal.name, city, hiddenName, "arbitraryPrivatePayload", "unsafeStoredFactor"]) expect(serialized).not.toContain(value);
    }
    // Curated history remains intact; safe responses must not depend on deleting it.
    expect((await prisma.match.findUniqueOrThrow({ where: { id: stored.id } })).explanation).toBe(secret);
    await prisma.profileFieldPrivacy.update({ where: { userId_field: { userId: candidate, field: "location" } }, data: { visibility: "PUBLIC" } });
    await prisma.userPreference.update({ where: { userId: candidate }, data: { locationVisibility: "PRIVATE" } });
    expect((await matching.viewMatch(viewer, stored.id)).breakdown.find(({ factor }) => factor === "geography")?.normalizedValue).toBe(0);
    await prisma.userPreference.update({ where: { userId: candidate }, data: { defaultProfileVisibility: "PRIVATE" } });
    expect((await matching.listMatches(viewer, 20)).some(({ candidateId }) => candidateId === candidate)).toBe(false);
    await expect(matching.viewMatch(viewer, stored.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);

  it("does not expose or charge an unseen match after its only core evidence becomes private", async () => {
    const { viewer, candidate, sharedGoal } = await goalPair();
    const match = (await matching.generateMatches(viewer, 20)).find(({ candidateId }) => candidateId === candidate)!;
    expect(match.status).toBe("GENERATED");
    await prisma.userGoal.update({ where: { userId_goalId: { userId: candidate, goalId: sharedGoal.id } }, data: { visibility: "PRIVATE" } });
    expect((await matching.showMatches(viewer, 20)).matches.some(({ id }) => id === match.id)).toBe(false);
    await expect(matching.viewMatch(viewer, match.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await usage(viewer)).toBe(0);
    expect(await prisma.match.findUnique({ where: { id: match.id }, select: { status: true, shownAt: true } }))
      .toEqual({ status: "GENERATED", shownAt: null });
  }, 30_000);

  it("deduplicates recommendation dates and keeps the saved identity stable", async () => {
    const { viewer, candidate } = await goalPair();
    const saved = await storedMatch(viewer, candidate, "SAVED", 2);
    await storedMatch(viewer, candidate, "SHOWN", 1);
    await storedMatch(viewer, candidate, "GENERATED");
    const matchingRows = (await matching.listMatches(viewer, 20)).filter(({ candidateId }) => candidateId === candidate);
    expect(matchingRows).toHaveLength(1);
    expect(matchingRows[0]).toMatchObject({ id: saved.id, status: "SAVED" });
    expect(await prisma.match.count({ where: { userId: viewer, candidateId: candidate } })).toBe(3);
    expect(await usage(viewer)).toBe(0);
  }, 30_000);

  it("claims concurrent discovery requests once and enforces the free daily allowance atomically", async () => {
    const viewer = await person();
    const sharedGoal = await goal();
    await attachGoal(viewer, sharedGoal.id);
    for (let index = 0; index < 7; index += 1) await attachGoal(await person(), sharedGoal.id);
    const [first, second] = await Promise.all([matching.showMatches(viewer, 20), matching.showMatches(viewer, 20)]);
    expect(first.matches).toHaveLength(5);
    expect(second.matches).toHaveLength(5);
    expect(new Set([...first.matches, ...second.matches].map(({ id }) => id)).size).toBe(5);
    expect(first.usage).toMatchObject({ used: 5, remaining: 0, limit: 5 });
    expect(second.usage).toMatchObject({ used: 5, remaining: 0, limit: 5 });
    expect(await usage(viewer)).toBe(5);
    expect(await prisma.match.count({ where: { userId: viewer, status: "SHOWN" } })).toBe(5);
    const unseen = await prisma.match.findFirstOrThrow({ where: { userId: viewer, status: "GENERATED" } });
    await expect(matching.viewMatch(viewer, unseen.id)).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED" });
    expect(await usage(viewer)).toBe(5);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: unseen.id } })).status).toBe("GENERATED");
  }, 60_000);

  it("meters direct viewing of a generated card once across simultaneous views and refreshes", async () => {
    const { viewer, candidate } = await goalPair();
    const match = (await matching.generateMatches(viewer, 20)).find(({ candidateId }) => candidateId === candidate)!;
    const views = await Promise.all([matching.viewMatch(viewer, match.id), matching.viewMatch(viewer, match.id)]);
    expect(views.every(({ status, shownAt, viewedAt }) => status === "VIEWED" && shownAt && viewedAt)).toBe(true);
    await matching.viewMatch(viewer, match.id);
    await matching.showMatches(viewer, 20);
    expect(await usage(viewer)).toBe(1);
    expect(await prisma.analyticsEvent.count({ where: { userId: viewer, type: "MATCH_VIEWED" } })).toBe(1);
  }, 30_000);

  it("preserves SAVED and ACCEPTED states when viewed and rejects terminal save/decline changes", async () => {
    const { viewer, candidate } = await goalPair();
    const saved = await storedMatch(viewer, candidate, "SAVED");
    expect((await matching.viewMatch(viewer, saved.id)).status).toBe("SAVED");
    await prisma.match.update({ where: { id: saved.id }, data: { status: "ACCEPTED", viewedAt: null, acceptedAt: new Date() } });
    expect((await matching.viewMatch(viewer, saved.id)).status).toBe("ACCEPTED");
    await expect(matching.setMatchSaved(viewer, saved.id, true)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(matching.setMatchSaved(viewer, saved.id, false)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(matching.declineMatch(viewer, saved.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.match.findUniqueOrThrow({ where: { id: saved.id } })).status).toBe("ACCEPTED");
    expect(await usage(viewer)).toBe(0);
  }, 30_000);

  it("applies block and pending-request safety to fresh retrieval and cached recommendations", async () => {
    const { viewer, candidate, sharedGoal } = await goalPair();
    const blockedBefore = await person();
    const pendingBefore = await person();
    await Promise.all([attachGoal(blockedBefore, sharedGoal.id), attachGoal(pendingBefore, sharedGoal.id)]);
    await prisma.block.create({ data: { blockerId: blockedBefore, blockedId: viewer } });
    await prisma.connectionRequest.create({ data: { senderId: pendingBefore, receiverId: viewer, relationshipType: "COLLABORATION", reason: "Pending incoming fixture" } });
    const initial = await matching.generateMatches(viewer, 20);
    expect(initial.some(({ candidateId }) => candidateId === blockedBefore || candidateId === pendingBefore)).toBe(false);
    const match = initial.find(({ candidateId }) => candidateId === candidate)!;
    expect(match).toBeTruthy();
    await prisma.connectionRequest.create({ data: { senderId: viewer, receiverId: candidate, relationshipType: "COLLABORATION", reason: "Pending outgoing fixture" } });
    expect((await matching.listMatches(viewer, 20)).some(({ candidateId }) => candidateId === candidate)).toBe(false);
    await prisma.connectionRequest.deleteMany({ where: { senderId: viewer, receiverId: candidate } });
    expect((await matching.listMatches(viewer, 20)).some(({ id }) => id === match.id)).toBe(true);
    await prisma.block.create({ data: { blockerId: viewer, blockedId: candidate } });
    expect((await matching.listMatches(viewer, 20)).some(({ candidateId }) => candidateId === candidate)).toBe(false);
    await expect(matching.viewMatch(viewer, match.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await usage(viewer)).toBe(0);
  }, 30_000);

  it("personalizes only from the viewer's authoritative connection feedback, not analytics or the peer's rating", async () => {
    const viewer = await person();
    const candidate = await person();
    const capability = await skill();
    const requested = await need(capability.name);
    await prisma.userNeed.create({ data: { userId: viewer, needId: requested.id } });
    await prisma.userSkill.create({ data: { userId: candidate, skillId: capability.id } });
    const initial = (await matching.listMatches(viewer, 20)).find(({ candidateId }) => candidateId === candidate)!;
    const historical = scoreMatch({ ...buildMatchEvidence({}, {}).signals, complementarySkills: 1 });
    // These are historical observations. Avoid the PostgreSQL default clock /
    // millisecond rounding crossing the application's strict future-date cutoff.
    const feedbackRecordedAt = new Date(Date.now() - 60_000);
    const connectionIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const peer = await person();
      const [userAId, userBId] = [viewer, peer].sort();
      const connection = await prisma.connection.create({ data: { userAId: userAId!, userBId: userBId!, relationshipType: "COLLABORATION" } });
      connectionIds.push(connection.id);
      const record = await storedMatch(viewer, peer, "ACCEPTED");
      await prisma.match.update({ where: { id: record.id }, data: { breakdown: historical.contributions } });
      await prisma.connectionFeedback.create({ data: { connectionId: connection.id, userId: peer, rating: "BAD_MATCH", createdAt: feedbackRecordedAt } });
    }
    await prisma.analyticsEvent.createMany({ data: Array.from({ length: 10 }, () => ({
      userId: viewer, type: "CONVERSATION_RATED" as const,
      metadata: { rating: "EXTREMELY_USEFUL", signals: historical.contributions, forgedQualityBoost: 100 },
    })) });
    const untrusted = (await matching.listMatches(viewer, 20)).find(({ candidateId }) => candidateId === candidate)!;
    expect(untrusted.score).toBe(initial.score);
    expect(untrusted.breakdown).toEqual(initial.breakdown);
    await prisma.connectionFeedback.createMany({ data: connectionIds.map((connectionId) => ({
      connectionId, userId: viewer, rating: "EXTREMELY_USEFUL" as const, createdAt: feedbackRecordedAt,
    })) });
    const personalized = (await matching.listMatches(viewer, 20)).find(({ candidateId }) => candidateId === candidate)!;
    const capabilityWeight = personalized.breakdown.find(({ factor }) => factor === "complementarySkills")!.weight;
    expect(capabilityWeight).toBeGreaterThan(MATCH_WEIGHTS.complementarySkills);
    expect(capabilityWeight).toBeLessThanOrEqual(MATCH_WEIGHTS.complementarySkills * 1.15);
    expect(personalized.score).toBeGreaterThan(initial.score);
    await prisma.connectionFeedback.updateMany({
      where: { userId: viewer, connectionId: { in: connectionIds } },
      data: { createdAt: new Date(Date.now() - 800 * 86_400_000) },
    });
    const expiredFeedback = (await matching.listMatches(viewer, 20)).find(({ candidateId }) => candidateId === candidate)!;
    expect(expiredFeedback.score).toBe(initial.score);
    expect(expiredFeedback.breakdown).toEqual(initial.breakdown);
  }, 30_000);
});
