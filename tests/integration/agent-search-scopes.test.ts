import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = Boolean(testDatabaseUrl && process.env.DATABASE_URL === testDatabaseUrl && new URL(testDatabaseUrl).pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(testDatabaseUrl).hostname));
if (testDatabaseUrl && !guarded) throw new Error("Agent search integration requires the exact opted-in loopback nexus_test database.");

type Scope = "all" | "people" | "opportunities" | "circles" | "events";
type Result = { scope: Scope; response: { action: string; answer: string; entityIds: string[]; sources: { type: string; id: string; label: string }[]; followUps: string[] }; usage: { used: number; remaining: number | null } };
describe.skipIf(!guarded)("Agent search scope and privacy API persistence", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let route: typeof import("@/app/api/agent/query/route");
  let globalSearch: typeof import("@/server/services/search-service").globalSearch;
  const actors = {} as Record<"viewer" | "public" | "private", { id: string; token: string }>;
  const marker = `agent-scope-${randomUUID()}`;
  const topic = `AgentTopic${randomUUID().replaceAll("-", "")}`;
  const userIds: string[] = []; const circleIds: string[] = []; const eventIds: string[] = []; const opportunityIds: string[] = []; const skillIds: string[] = []; const removalIds: string[] = [];
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;
  let publicCircleId = ""; let privateCircleId = ""; let publicEventId = ""; let privateEventId = ""; let opportunityId = "";

  function request(body: unknown, token: string | null = actors.viewer.token, requestOrigin = origin) {
    return route.POST(new NextRequest(`${origin}/api/agent/query`, { method: "POST", headers: { origin: requestOrigin, "content-type": "application/json", ...(token ? { cookie: `nexus_session=${token}` } : {}) }, body: JSON.stringify(body) }), { params: Promise.resolve({}) });
  }
  async function query(scope: Scope, text = `Find someone who understands ${topic}`) {
    const response = await request({ query: text, scope });
    const envelope = await response.json() as { data: Result; error?: { code: string; message: string } };
    expect(response.status, JSON.stringify(envelope.error)).toBe(200); return envelope.data;
  }
  async function restrict(subjectType: "USER" | "CIRCLE", subjectId: string) {
    const removal = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType, subjectId, reason: "Guarded Agent privacy regression fixture" } });
    removalIds.push(removal.id);
    return prisma.contentRestriction.create({ data: { subjectType, subjectId, removalActionId: removal.id } });
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma")); route = await import("@/app/api/agent/query/route");
    ({ globalSearch } = await import("@/server/services/search-service"));
    const sessions = await import("@/lib/auth/session");
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(documents).toHaveLength(2);
    const now = new Date();
    for (const actor of ["viewer", "public", "private"] as const) {
      const user = await prisma.user.create({ data: {
        email: `${marker}-${actor}@nexus.test`, referralCode: `${marker}-${actor}`, emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: `${actor} fixture`, lastName: "Member", headline: actor === "private" ? "A nonpublic source must never appear" : "Publicly shared engineering expertise" } }, preference: { create: { defaultProfileVisibility: "PUBLIC" } },
        legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
      } });
      userIds.push(user.id); const token = await sessions.createSessionToken({ userId: user.id, role: "USER", emailVerified: true, onboardingCompleted: true }); await sessions.persistSession(user.id, token); actors[actor] = { id: user.id, token };
    }
    const skill = await prisma.skill.create({ data: { name: topic, slug: marker, category: "Engineering" } }); skillIds.push(skill.id);
    await prisma.userSkill.createMany({ data: [{ userId: actors.public.id, skillId: skill.id, visibility: "PUBLIC" }, { userId: actors.private.id, skillId: skill.id, visibility: "PRIVATE" }] });
    const opportunity = await prisma.opportunity.create({ data: { creatorId: actors.public.id, slug: `${marker}-opportunity`, type: "COLLABORATION", title: `${topic} project`, description: "A publicly offered engineering collaboration." } }); opportunityIds.push(opportunity.id); opportunityId = opportunity.id;
    for (const visibility of ["PUBLIC", "INVITE_ONLY"] as const) {
      const circle = await prisma.circle.create({ data: { creatorId: actors.public.id, slug: `${marker}-${visibility}`, name: `${topic} ${visibility} circle`, description: "A Circle used to check grounded search access.", rules: "Be constructive and protect private member context.", category: "Engineering", visibility } }); circleIds.push(circle.id);
      const event = await prisma.event.create({ data: { organizerId: actors.public.id, circleId: circle.id, slug: `${marker}-event-${visibility}`, title: `${topic} ${visibility} workshop`, description: "An event whose visibility must respect its Circle.", startsAt: new Date(Date.now() + 86_400_000), timezone: "UTC", mode: "ONLINE", meetingUrl: "https://private.invalid/never-ground-joining-details" } }); eventIds.push(event.id);
      if (visibility === "PUBLIC") { publicCircleId = circle.id; publicEventId = event.id; } else { privateCircleId = circle.id; privateEventId = event.id; }
    }
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.contentRestriction.deleteMany({ where: { removalActionId: { in: removalIds } } }); await prisma.moderationAction.deleteMany({ where: { id: { in: removalIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } }); await prisma.circle.deleteMany({ where: { id: { in: circleIds } } }); await prisma.opportunity.deleteMany({ where: { id: { in: opportunityIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }); await prisma.skill.deleteMany({ where: { id: { in: skillIds } } }); await prisma.$disconnect();
  }, 30_000);

  it("uses actual public skill matches without arbitrary discovery candidates or private graph evidence", async () => {
    const result = await query("people");
    expect(result).toMatchObject({ scope: "people", response: { action: "SHOW_PEOPLE", entityIds: [actors.public.id] }, usage: { used: 1 } });
    expect(result.response.followUps).toHaveLength(1);
    expect(result.response.answer.length).toBeGreaterThan(200);
    expect(result.response.sources).toEqual([{ type: "user", id: actors.public.id, label: "public fixture Member — Publicly shared engineering expertise" }]);
    expect(await prisma.usageRecord.count({ where: { userId: actors.viewer.id, type: "DAILY_DISCOVERY" } })).toBe(0);
    expect(JSON.stringify(result)).not.toMatch(/nonpublic source|never-ground-joining-details/);
    const event = await prisma.analyticsEvent.findFirstOrThrow({ where: { userId: actors.viewer.id, type: "AGENT_QUERY" }, orderBy: { createdAt: "desc" } });
    expect(event.metadata).toEqual({ action: "SHOW_PEOPLE", sourceCount: 1, scope: "people" });
  });

  it("returns only scoped public opportunities, Circles and events with aligned actions", async () => {
    for (const [scope, type, id, action] of [["opportunities", "opportunity", opportunityId, "SHOW_OPPORTUNITIES"], ["circles", "circle", publicCircleId, "SHOW_CIRCLES"], ["events", "event", publicEventId, "SHOW_EVENTS"]] as const) {
      const result = await query(scope, topic);
      expect(result.scope).toBe(scope); expect(result.response.action).toBe(action); expect(result.response.sources).toHaveLength(1);
      expect(result.response.sources[0]).toMatchObject({ type, id }); expect(result.response.entityIds).toEqual([id]);
      expect(result.response.entityIds).not.toContain(privateCircleId); expect(result.response.entityIds).not.toContain(privateEventId);
      expect(JSON.stringify(result)).not.toContain("never-ground-joining-details");
    }
  });

  it("excludes blocked people and their content without affecting unrelated records", async () => {
    const block = await prisma.block.create({ data: { blockerId: actors.viewer.id, blockedId: actors.public.id } });
    try {
      const result = await query("all", topic);
      expect(result.response.sources).toEqual([]); expect(result.response.entityIds).toEqual([]); expect(result.response.answer).toContain("could not find a grounded result");
    } finally { await prisma.block.delete({ where: { id: block.id } }); }
  });

  it("hides removed parent Circle events and moderated resource creators", async () => {
    const removedCircle = await restrict("CIRCLE", publicCircleId);
    try {
      expect((await query("events", topic)).response.sources).toEqual([]);
      expect((await globalSearch(actors.viewer.id, topic)).circles).toEqual([]);
    } finally { await prisma.contentRestriction.delete({ where: { id: removedCircle.id } }); }
    const removedCreator = await restrict("USER", actors.public.id);
    try {
      const result = await query("all", topic);
      expect(result.response.sources).toEqual([]); expect(result.response.entityIds).toEqual([]);
    } finally { await prisma.contentRestriction.delete({ where: { id: removedCreator.id } }); }
  });

  it("accepts private-Circle events only for active members and never exposes joining URLs", async () => {
    const member = await prisma.circleMember.create({ data: { userId: actors.viewer.id, circleId: privateCircleId, status: "ACTIVE" } });
    try {
      expect((await globalSearch(actors.viewer.id, topic)).events.map(({ id }) => id).sort()).toEqual([publicEventId, privateEventId].sort());
      await prisma.circleMember.update({ where: { id: member.id }, data: { status: "LEFT" } });
      expect((await globalSearch(actors.viewer.id, topic)).events.map(({ id }) => id)).toEqual([publicEventId]);
    } finally { await prisma.circleMember.delete({ where: { id: member.id } }); }
  });

  it("rejects unknown scope, unauthenticated and cross-origin requests without charging usage", async () => {
    const before = await prisma.usageRecord.findFirstOrThrow({ where: { userId: actors.viewer.id, type: "AI_QUERY" } });
    expect((await request({ query: topic, scope: "private" })).status).toBe(422);
    expect((await request({ query: topic }, null)).status).toBe(401);
    expect((await request({ query: topic }, actors.viewer.token, "https://untrusted.example")).status).toBe(400);
    expect((await prisma.usageRecord.findUniqueOrThrow({ where: { id: before.id } })).quantity).toBe(before.quantity);
  });
});
