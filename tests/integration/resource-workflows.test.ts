import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guardedDatabase = Boolean(testDatabaseUrl && new URL(testDatabaseUrl).pathname === "/nexus_test");
const describeWithDatabase = guardedDatabase ? describe : describe.skip;

describeWithDatabase("Resource management workflows", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let opportunities: typeof import("@/server/services/opportunity-service");
  let community: typeof import("@/server/services/community-service");
  let membership: typeof import("@/server/services/circle-membership-service");
  const suffix = crypto.randomUUID().slice(0, 10);
  const userIds: string[] = [];
  let eventId: string;
  let opportunityId: string;
  let applicationId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "resource-integration-secret-over-32-characters";
    ({ prisma } = await import("@/lib/db/prisma"));
    opportunities = await import("@/server/services/opportunity-service");
    community = await import("@/server/services/community-service");
    membership = await import("@/server/services/circle-membership-service");
    for (const [index, name] of ["Owner", "Applicant", "Waitlisted"].entries()) {
      const user = await prisma.user.create({ data: { email: `resource-${name.toLowerCase()}-${suffix}@nexus.test`, referralCode: `RESOURCE-${suffix}-${index}`, emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), profile: { create: { firstName: name, lastName: suffix } }, preference: { create: { defaultProfileVisibility: "PRIVATE" } } } });
      userIds.push(user.id);
    }
    const opportunity = await opportunities.createOpportunity(userIds[0]!, { title: `Workflow opportunity ${suffix}`, description: "A real integration opportunity with scoped application review.", type: "COLLABORATION", visibility: "PUBLIC", remote: true, skills: [] });
    opportunityId = opportunity.id;
    const event = await community.createEvent(userIds[0]!, { title: `Workflow event ${suffix}`, description: "A capacity-limited integration event with a private meeting link.", startsAt: new Date(Date.now() + 86_400_000).toISOString(), timezone: "Asia/Kolkata", mode: "ONLINE", meetingUrl: "https://example.com/private-meeting", capacity: 1, tags: [] });
    eventId = event.id;
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("lets only owners read applications, preserves private identity, and tracks review status", async () => {
    const application = await opportunities.applyToOpportunity(userIds[1]!, opportunityId, "I can contribute backend engineering to the project.");
    applicationId = application.id;
    expect(await prisma.engagementEvent.count({
      where: { sourceType: "OPPORTUNITY_APPLICATION", sourceId: applicationId, eventType: "OPPORTUNITY_APPLICATION_CREATED" },
    })).toBe(2);
    await expect(opportunities.listOpportunityApplications(userIds[2]!, opportunityId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(opportunities.updateOpportunityStatus(userIds[2]!, opportunityId, "CLOSED")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const applications = await opportunities.listOpportunityApplications(userIds[0]!, opportunityId);
    expect(applications).toHaveLength(1);
    expect(applications[0]?.user.profile.firstName).toBeNull();
    await expect(opportunities.reviewOpportunityApplication(userIds[1]!, opportunityId, applicationId, "ACCEPTED")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(opportunities.reviewOpportunityApplication(userIds[2]!, opportunityId, applicationId, "ACCEPTED")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(opportunities.reviewOpportunityApplication(userIds[0]!, opportunityId, applicationId, "SHORTLISTED")).resolves.toMatchObject({ status: "SHORTLISTED" });
    await expect(opportunities.reviewOpportunityApplication(userIds[0]!, opportunityId, applicationId, "REVIEWING")).resolves.toMatchObject({ status: "REVIEWING" });
    await expect(opportunities.reviewOpportunityApplication(userIds[0]!, opportunityId, applicationId, "SHORTLISTED")).resolves.toMatchObject({ status: "SHORTLISTED" });
    expect((await opportunities.getOpportunity(userIds[1]!, opportunityId)).applications[0]?.status).toBe("SHORTLISTED");
    expect(await prisma.notification.count({ where: { userId: userIds[1]!, actionUrl: `/opportunities/${opportunityId}` } })).toBe(3);
    expect(await prisma.engagementEvent.count({ where: { recipientId: userIds[1]!, sourceId: applicationId, eventType: "OPPORTUNITY_APPLICATION_UPDATED" } })).toBe(3);
  });

  it("supports closing a listing and applicant withdrawal without allowing owner-forged withdrawal", async () => {
    await expect(opportunities.reviewOpportunityApplication(userIds[0]!, opportunityId, applicationId, "WITHDRAWN")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await opportunities.updateOpportunityStatus(userIds[0]!, opportunityId, "CLOSED");
    expect((await opportunities.listOpportunities(userIds[0]!, { view: "mine", limit: 50 })).opportunities.some(({ id }) => id === opportunityId)).toBe(true);
    expect((await opportunities.listOpportunities(userIds[1]!, { view: "applied", limit: 50 })).opportunities.some(({ id }) => id === opportunityId)).toBe(true);
    await expect(opportunities.applyToOpportunity(userIds[2]!, opportunityId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await opportunities.reviewOpportunityApplication(userIds[1]!, opportunityId, applicationId, "WITHDRAWN");
    await expect(opportunities.reviewOpportunityApplication(userIds[0]!, opportunityId, applicationId, "ACCEPTED")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("enforces capacity, hides meeting details from the waiting list, and promotes the next member when a place opens", async () => {
    expect((await community.getEvent(userIds[1]!, eventId)).meetingUrl).toBeNull();
    await expect(community.rsvpEvent(userIds[1]!, eventId, "RSVP")).resolves.toMatchObject({ status: "RSVP" });
    await expect(community.rsvpEvent(userIds[2]!, eventId, "RSVP")).resolves.toMatchObject({ status: "WAITLISTED" });
    const before = await community.getEvent(userIds[2]!, eventId);
    expect(before).toMatchObject({ viewerStatus: "WAITLISTED", meetingUrl: null, conversation: null, _count: { attendees: 1 } });
    const eventConversation = (await community.getEvent(userIds[1]!, eventId)).conversation!;
    await community.rsvpEvent(userIds[1]!, eventId, "CANCELLED");
    expect((await prisma.conversationParticipant.findUnique({ where: { conversationId_userId: { conversationId: eventConversation.id, userId: userIds[1]! } } }))?.status).toBe("LEFT");
    const promoted = await community.getEvent(userIds[2]!, eventId);
    expect(promoted).toMatchObject({ viewerStatus: "RSVP", meetingUrl: "https://example.com/private-meeting", _count: { attendees: 1 } });
    expect(promoted.conversation?.id).toBe(eventConversation.id);
    await community.rsvpEvent(userIds[2]!, eventId, "CANCELLED");
    await community.rsvpEvent(userIds[1]!, eventId, "RSVP");
    expect((await community.getEvent(userIds[1]!, eventId)).meetingUrl).toBeTruthy();
  });

  it("restricts event cancellation to the organizer and revokes attendee access", async () => {
    await expect(community.cancelEvent(userIds[1]!, eventId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await community.cancelEvent(userIds[0]!, eventId);
    expect(await community.getEvent(userIds[1]!, eventId)).toMatchObject({ meetingUrl: null, conversation: null, viewerStatus: "CANCELLED" });
    await expect(community.rsvpEvent(userIds[1]!, eventId, "RSVP")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("loads Circle membership directly and handles concurrent join, leave, and rejoin without double counting", async () => {
    const circle = await community.createCircle(userIds[0]!, { name: `Circle ${suffix}`, description: "A useful Circle for testing discussion membership behavior.", rules: "Be helpful and respect private context.", category: "Engineering", visibility: "PUBLIC", tags: [] });
    await Promise.all([community.joinCircle(userIds[1]!, circle.id), community.joinCircle(userIds[1]!, circle.id)]);
    expect(await community.getCircle(userIds[1]!, circle.id)).toMatchObject({ memberCount: 2, viewerMembership: { status: "ACTIVE" } });
    const post = await community.createCirclePost(userIds[0]!, circle.id, { type: "DISCUSSION", body: "What should we ship first?" });
    await community.createCircleComment(userIds[1]!, post.id, "Start with the workflow that unlocks customer value.");
    expect(await community.listCircleComments(userIds[0]!, post.id, 50)).toHaveLength(1);
    await community.leaveCircle(userIds[1]!, circle.id);
    await community.leaveCircle(userIds[1]!, circle.id);
    await expect(community.createCircleComment(userIds[1]!, post.id, "No longer permitted")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await community.getCircle(userIds[0]!, circle.id)).memberCount).toBe(1);
    await community.joinCircle(userIds[1]!, circle.id);
    expect((await community.getCircle(userIds[1]!, circle.id)).memberCount).toBe(2);
    const membership = await prisma.circleMember.findUniqueOrThrow({ where: { circleId_userId: { circleId: circle.id, userId: userIds[1]! } } });
    const activeEpisodes = await prisma.engagementEvent.findMany({
      where: { sourceType: "CIRCLE_MEMBERSHIP", sourceId: membership.id, recipientId: userIds[1]!, payload: { path: ["status"], equals: "ACTIVE" } },
      select: { idempotencyKey: true },
    });
    expect(activeEpisodes).toHaveLength(2);
    expect(new Set(activeEpisodes.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(2);
  });

  it("keeps private Circle invitations pending until the invitee consents and hides discussions from previews", async () => {
    const circle = await community.createCircle(userIds[0]!, { name: `Private ${suffix}`, description: "Private discussion and confidential membership details remain restricted.", rules: "Members must respect the Circle's private discussions.", category: "Private builders", visibility: "INVITE_ONLY", tags: ["Secret topic"] });
    await community.createCirclePost(userIds[0]!, circle.id, { type: "DISCUSSION", body: "Confidential discussion for accepted members only." });
    await expect(community.joinCircle(userIds[1]!, circle.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(membership.inviteCircleMember(userIds[1]!, circle.id, userIds[2]!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const invited = await membership.inviteCircleMember(userIds[0]!, circle.id, userIds[1]!);
    expect(invited).toMatchObject({ status: "PENDING" });
    expect(invited.invitedAt).toBeTruthy();
    expect((await community.getCircle(userIds[1]!, circle.id)).preview).toBe(true);
    const preview = await community.getCircle(userIds[1]!, circle.id);
    expect(preview.members).toEqual([]);
    expect(preview.tags).toEqual([]);
    expect(preview.description).not.toContain("confidential membership");
    await expect(community.listCirclePosts(userIds[1]!, circle.id, 50)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(membership.reviewCircleMembership(userIds[0]!, circle.id, invited.id, true)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(membership.respondCircleInvitation(userIds[2]!, circle.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await community.joinCircle(userIds[1]!, circle.id)).status).toBe("PENDING");
    await membership.respondCircleInvitation(userIds[1]!, circle.id, true);
    expect((await community.listCirclePosts(userIds[1]!, circle.id, 50))).toHaveLength(1);
    expect((await community.getCircle(userIds[1]!, circle.id)).memberCount).toBe(2);
    await membership.inviteCircleMember(userIds[0]!, circle.id, userIds[1]!);
    await community.joinCircle(userIds[1]!, circle.id);
    expect((await community.getCircle(userIds[1]!, circle.id)).viewerMembership?.status).toBe("ACTIVE");
    expect((await community.getCircle(userIds[1]!, circle.id)).memberCount).toBe(2);
    await membership.reviewCircleMembership(userIds[0]!, circle.id, invited.id, false);
    await expect(community.listCirclePosts(userIds[1]!, circle.id, 50)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(community.leaveCircle(userIds[1]!, circle.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(community.joinCircle(userIds[1]!, circle.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await membership.inviteCircleMember(userIds[0]!, circle.id, userIds[1]!);
    await membership.respondCircleInvitation(userIds[1]!, circle.id, true);
    const invitationEpisodes = await prisma.engagementEvent.findMany({
      where: { sourceType: "CIRCLE_MEMBERSHIP", sourceId: invited.id, recipientId: userIds[1]!, payload: { path: ["status"], equals: "INVITED" } },
      select: { idempotencyKey: true },
    });
    const acceptanceEpisodes = await prisma.engagementEvent.findMany({
      where: { sourceType: "CIRCLE_MEMBERSHIP", sourceId: invited.id, recipientId: userIds[0]!, payload: { path: ["status"], equals: "ACCEPTED" } },
      select: { idempotencyKey: true },
    });
    expect(invitationEpisodes).toHaveLength(2);
    expect(acceptanceEpisodes).toHaveLength(2);
    expect(new Set([...invitationEpisodes, ...acceptanceEpisodes].map(({ idempotencyKey }) => idempotencyKey)).size).toBe(4);
    const next = await membership.inviteCircleMember(userIds[0]!, circle.id, `resource-waitlisted-${suffix}@nexus.test`);
    await membership.respondCircleInvitation(userIds[2]!, circle.id, false);
    expect((await prisma.circleMember.findUnique({ where: { id: next.id } }))?.status).toBe("LEFT");
    await expect(membership.respondCircleInvitation(userIds[2]!, circle.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lets owners approve private join requests and rejects invitations to blocked or banned members", async () => {
    const circle = await community.createCircle(userIds[0]!, { name: `Request ${suffix}`, description: "A private Circle where membership requires owner approval.", rules: "Stay constructive and preserve private information.", category: "Engineering", visibility: "PRIVATE", tags: [] });
    const pending = await community.joinCircle(userIds[1]!, circle.id);
    expect(pending).toMatchObject({ status: "PENDING", invitedAt: null });
    await expect(membership.respondCircleInvitation(userIds[1]!, circle.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await membership.reviewCircleMembership(userIds[0]!, circle.id, pending.id, true);
    expect((await community.getCircle(userIds[1]!, circle.id)).viewerMembership?.status).toBe("ACTIVE");
    await community.leaveCircle(userIds[1]!, circle.id);
    const repeatedPending = await community.joinCircle(userIds[1]!, circle.id);
    await membership.reviewCircleMembership(userIds[0]!, circle.id, repeatedPending.id, true);
    const requestedEpisodes = await prisma.engagementEvent.findMany({
      where: { sourceType: "CIRCLE_MEMBERSHIP", sourceId: pending.id, recipientId: userIds[0]!, payload: { path: ["status"], equals: "REQUESTED" } },
      select: { idempotencyKey: true },
    });
    const approvedEpisodes = await prisma.engagementEvent.findMany({
      where: { sourceType: "CIRCLE_MEMBERSHIP", sourceId: pending.id, recipientId: userIds[1]!, payload: { path: ["status"], equals: "APPROVED" } },
      select: { idempotencyKey: true },
    });
    expect(requestedEpisodes).toHaveLength(2);
    expect(approvedEpisodes).toHaveLength(2);
    const block = await prisma.block.create({ data: { blockerId: userIds[0]!, blockedId: userIds[2]! } });
    await expect(membership.inviteCircleMember(userIds[0]!, circle.id, userIds[2]!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.block.delete({ where: { id: block.id } });
    await prisma.user.update({ where: { id: userIds[2]! }, data: { status: "BANNED" } });
    await expect(membership.inviteCircleMember(userIds[0]!, circle.id, userIds[2]!)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.user.update({ where: { id: userIds[2]! }, data: { status: "ACTIVE" } });
  });

  it("filters joined Circles and attended or online events before applying the page limit", async () => {
    const marker = `Filtered ${suffix}`;
    const circle = await community.createCircle(userIds[0]!, { name: `${marker} small Circle`, description: "A joined community that ranks below the first global catalog page.", rules: "Respect private information and help other members.", category: "Engineering", visibility: "PUBLIC", tags: [] });
    await community.joinCircle(userIds[1]!, circle.id);
    await prisma.circle.createMany({ data: Array.from({ length: 31 }, (_, index) => ({ creatorId: userIds[0]!, name: `${marker} large Circle ${index}`, slug: `filtered-circle-${suffix}-${index}`, description: "A larger unrelated community in the same search results.", rules: "Be constructive and respect others.", category: "Engineering", visibility: "PUBLIC" as const, memberCount: 100 + index })) });
    expect((await community.listCircles(userIds[1]!, marker, 30)).some(({ id }) => id === circle.id)).toBe(false);
    expect((await community.listCircles(userIds[1]!, marker, 30, { view: "joined", category: "Engineering" })).map(({ id }) => id)).toEqual([circle.id]);
    expect(await community.listCircles(userIds[1]!, marker, 30, { view: "joined", category: "Design" })).toHaveLength(0);

    const event = await community.createEvent(userIds[0]!, { title: `${marker} distant event`, description: "A confirmed online event beyond the first page of upcoming gatherings.", startsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(), timezone: "Asia/Kolkata", mode: "ONLINE", meetingUrl: "https://example.com/filtered-meeting", tags: [] });
    await community.rsvpEvent(userIds[1]!, event.id, "RSVP");
    await prisma.event.createMany({ data: Array.from({ length: 31 }, (_, index) => ({ organizerId: userIds[0]!, title: `${marker} earlier event ${index}`, slug: `filtered-event-${suffix}-${index}`, description: "An unrelated in-person event that starts earlier.", startsAt: new Date(Date.now() + 86_400_000 + index * 60_000), timezone: "Asia/Kolkata", mode: "OFFLINE" as const })) });
    expect((await community.listEvents(userIds[1]!, 30, { q: marker })).some(({ id }) => id === event.id)).toBe(false);
    expect((await community.listEvents(userIds[1]!, 30, { view: "attending", q: marker })).map(({ id }) => id)).toEqual([event.id]);
    expect((await community.listEvents(userIds[1]!, 30, { mode: "ONLINE", q: marker })).map(({ id }) => id)).toEqual([event.id]);
  });

  it("removes only the caller's save and permits removal after a listing closes", async () => {
    await opportunities.updateOpportunityStatus(userIds[0]!, opportunityId, "OPEN");
    await opportunities.saveOpportunity(userIds[1]!, opportunityId);
    await opportunities.saveOpportunity(userIds[2]!, opportunityId);
    await opportunities.unsaveOpportunity(userIds[1]!, opportunityId);
    expect(await prisma.opportunitySave.findUnique({ where: { opportunityId_userId: { opportunityId, userId: userIds[1]! } } })).toBeNull();
    expect(await prisma.opportunitySave.findUnique({ where: { opportunityId_userId: { opportunityId, userId: userIds[2]! } } })).not.toBeNull();
    await opportunities.updateOpportunityStatus(userIds[0]!, opportunityId, "CLOSED");
    expect((await opportunities.listOpportunities(userIds[2]!, { view: "saved", limit: 50 })).opportunities.some(({ id }) => id === opportunityId)).toBe(true);
    await opportunities.unsaveOpportunity(userIds[2]!, opportunityId);
    await expect(opportunities.unsaveOpportunity(userIds[2]!, opportunityId)).resolves.toEqual({ saved: false });
    expect(await prisma.opportunitySave.count({ where: { opportunityId } })).toBe(0);
  });

  it("edits owner opportunity details, deduplicates skills, and preserves slug and applications", async () => {
    const original = await opportunities.createOpportunity(userIds[0]!, { title: `Editable opportunity ${suffix}`, description: "A public opportunity with a budget and editable skill requirements.", type: "PROJECT", visibility: "PUBLIC", remote: true, skills: ["TypeScript", "typescript"], budgetMin: 100, budgetMax: 500, location: "Remote", deadline: new Date(Date.now() + 86_400_000).toISOString() });
    expect(original.skills).toHaveLength(1);
    const application = await opportunities.applyToOpportunity(userIds[1]!, original.id, "I can help with this editable project.");
    await expect(opportunities.updateOpportunity(userIds[1]!, original.id, { title: "Unauthorized edit" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(opportunities.updateOpportunity(userIds[0]!, original.id, { budgetMin: 600 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const revised = await opportunities.updateOpportunity(userIds[0]!, original.id, { title: `Updated project ${suffix}`, type: "FREELANCE", skills: ["C++", "c++", "C#"], budgetMin: null, budgetMax: 50, location: null, deadline: null });
    expect(revised).toMatchObject({ title: `Updated project ${suffix}`, type: "FREELANCE", slug: original.slug, remote: true, visibility: "PUBLIC", status: "OPEN", budgetMin: null, location: null, deadline: null });
    expect(revised.skills.map(({ skill }) => skill.name.toLowerCase()).sort()).toEqual(["c#", "c++"]);
    expect(await prisma.opportunityApplication.findUnique({ where: { id: application.id } })).toMatchObject({ opportunityId: original.id, status: "APPLIED" });
    expect(await prisma.engagementEvent.count({ where: { recipientId: userIds[0]!, sourceId: original.id, eventType: "OPPORTUNITY_CREATED" } })).toBe(1);
    expect(await prisma.engagementEvent.count({ where: { recipientId: userIds[0]!, sourceId: original.id, eventType: "OPPORTUNITY_UPDATED" } })).toBe(1);
    await opportunities.updateOpportunity(userIds[0]!, original.id, { skills: [] });
    expect((await opportunities.getOpportunity(userIds[0]!, original.id)).skills).toHaveLength(0);
  });

  it("edits upcoming events, promotes waiting members, and keeps cancelled events in the organizer workspace", async () => {
    const original = await community.createEvent(userIds[0]!, { title: `Editable event ${suffix}`, description: "A workshop whose organizer can refine details without losing RSVPs.", startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), endsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), timezone: "Asia/Kolkata", mode: "ONLINE", meetingUrl: "https://example.com/original-meeting", capacity: 1, tags: ["Workshop"] });
    await community.rsvpEvent(userIds[1]!, original.id, "RSVP");
    await community.rsvpEvent(userIds[2]!, original.id, "RSVP");
    expect((await community.listEvents(userIds[2]!, 50, { view: "attending" })).find(({ id }) => id === original.id)?.attendees).toEqual([{ status: "WAITLISTED" }]);
    await expect(community.updateEvent(userIds[1]!, original.id, { title: "Unauthorized edit" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(community.updateEvent(userIds[0]!, original.id, { startsAt: new Date(Date.now() + 4 * 86_400_000).toISOString() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const revised = await community.updateEvent(userIds[0]!, original.id, { title: `Expanded event ${suffix}`, capacity: 2, meetingUrl: "https://example.com/revised-meeting", endsAt: null });
    expect(revised).toMatchObject({ slug: original.slug, title: `Expanded event ${suffix}`, endsAt: null, capacity: 2, owner: true, _count: { attendees: 2 } });
    const promoted = await community.getEvent(userIds[2]!, original.id);
    expect(promoted).toMatchObject({ viewerStatus: "RSVP", meetingUrl: "https://example.com/revised-meeting" });
    expect(await prisma.conversationParticipant.findUnique({ where: { conversationId_userId: { conversationId: promoted.conversation!.id, userId: userIds[2]! } } })).toMatchObject({ status: "ACTIVE" });
    expect(await prisma.conversation.findUnique({ where: { id: promoted.conversation!.id } })).toMatchObject({ title: `Expanded event ${suffix}` });
    expect(await prisma.notification.count({ where: { userId: userIds[1]!, title: "Event details updated", actionUrl: `/events/${original.id}` } })).toBe(1);
    await expect(community.updateEvent(userIds[0]!, original.id, { capacity: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await community.cancelEvent(userIds[0]!, original.id);
    expect((await community.listEvents(userIds[0]!, 50, { view: "hosting" })).find(({ id }) => id === original.id)).toMatchObject({ owner: true, meetingUrl: null });
    await expect(community.updateEvent(userIds[0]!, original.id, { title: "Reviving a cancelled event" })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
