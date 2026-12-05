import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
function safeDatabase(value: string | undefined) {
  if (!value || process.env.DATABASE_URL !== value) return false;
  try {
    const url = new URL(value); const query = [...url.searchParams];
    return ["postgres:", "postgresql:"].includes(url.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.pathname === "/nexus_test"
      && (query.length === 0 || (query.length === 1 && query[0]![0] === "schema" && query[0]![1] === "public"));
  } catch { return false; }
}
const guarded = safeDatabase(testDatabaseUrl);
if (testDatabaseUrl && !guarded) throw new Error("Profile viewer integration requires exactly the opted-in loopback nexus_test database.");

type Actor = "owner" | "viewer" | "third";
type Context = { isSelf: boolean; connectionStatus: "NONE" | "PENDING_SENT" | "PENDING_RECEIVED" | "CONNECTED"; requestId: string | null; conversationId: string | null; canRequest: boolean };
type Profile = { id: string; profile: Record<string, unknown>; viewer: Context; skills: { skill: { name: string } }[]; projects: { project: { id: string; title: string; description: string } }[] };
type Handler = (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>;

describe.skipIf(!guarded)("Profile viewer context and field privacy API persistence", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let profileRoute: typeof import("@/app/api/profile/[id]/route");
  let requestRoute: typeof import("@/app/api/connections/route");
  let acceptRoute: typeof import("@/app/api/connections/requests/[id]/accept/route");
  const marker = `profile-viewer-${randomUUID()}`; const userIds: string[] = []; const skillIds: string[] = []; const projectIds: string[] = []; const conversationIds: string[] = []; const removalIds: string[] = []; const storageIds: string[] = [];
  const actors = {} as Record<Actor, { id: string; token: string }>;
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;
  let avatarId = ""; let publicProjectId = "";
  const baseContext: Context = { isSelf: false, connectionStatus: "NONE", requestId: null, conversationId: null, canRequest: false };

  function invoke(handler: Handler, actor: Actor | null, method: string, path: string, id: string, body?: unknown) {
    return handler(new NextRequest(new URL(path, origin), { method, headers: { origin, "content-type": "application/json", ...(actor ? { cookie: `nexus_session=${actors[actor].token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({ id }) });
  }
  async function success<T>(response: Response, status = 200): Promise<T> {
    const envelope = await response.json() as { data: T; error?: { code: string; message: string } };
    expect(response.status, JSON.stringify(envelope.error)).toBe(status); return envelope.data;
  }
  async function read(actor: Actor = "viewer", target: Actor = "owner") {
    return (await success<{ user: Profile }>(await invoke(profileRoute.GET, actor, "GET", `/api/profile/${actors[target].id}`, actors[target].id))).user;
  }
  async function denied(actor: Actor | null, target: Actor, status = 404) {
    const response = await invoke(profileRoute.GET, actor, "GET", `/api/profile/${actors[target].id}`, actors[target].id);
    const envelope = await response.json() as { data?: unknown; error?: { code: string } };
    expect(response.status).toBe(status); expect(envelope.data).toBeUndefined(); expect(envelope.error).toBeDefined();
    expect(JSON.stringify(envelope)).not.toContain("Owner-only planning context");
  }
  async function pending(sender: Actor = "viewer", receiver: Actor = "owner") {
    return (await success<{ request: { id: string; status: string } }>(await invoke(requestRoute.POST, sender, "POST", "/api/connections", "", { receiverId: actors[receiver].id, relationshipType: "COLLABORATION", reason: `A useful classroom collaboration ${randomUUID()}` }), 201)).request;
  }
  async function accepted(sender: Actor = "viewer", receiver: Actor = "owner") {
    const request = await pending(sender, receiver);
    const result = await success<{ connection: { id: string; conversation: { id: string } | null } }>(await invoke(acceptRoute.POST, receiver, "POST", `/api/connections/requests/${request.id}/accept`, request.id, {}));
    expect(result.connection.conversation?.id).toBeTruthy();
    const conversationId = result.connection.conversation!.id; conversationIds.push(conversationId);
    return { requestId: request.id, connectionId: result.connection.id, conversationId };
  }
  async function restrict(subjectType: "USER" | "PROFILE" | "CONNECTION_REQUEST" | "CONVERSATION" | "STORAGE_OBJECT", subjectId: string) {
    const action = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType, subjectId, reason: "Disposable profile viewer privacy regression" } }); removalIds.push(action.id);
    return prisma.contentRestriction.create({ data: { subjectType, subjectId, removalActionId: action.id } });
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma")); profileRoute = await import("@/app/api/profile/[id]/route"); requestRoute = await import("@/app/api/connections/route"); acceptRoute = await import("@/app/api/connections/requests/[id]/accept/route");
    const sessions = await import("@/lib/auth/session"); const now = new Date();
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } }); expect(documents).toHaveLength(2);
    for (const actor of ["owner", "viewer", "third"] as const) {
      const user = await prisma.user.create({ data: {
        email: `${marker}-${actor}@nexus.test`, referralCode: `${marker}-${actor}`, status: "ACTIVE", emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: actor, lastName: "Profile fixture", headline: "Public engineering experience", bio: "Owner-only planning context", city: "Bengaluru", country: "India", currentFocus: "A public classroom prototype", currentLearning: "Connection-only research", languages: ["English"] } },
        preference: { create: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PRIVATE", messagingPermission: "REQUESTS" } },
        profilePrivacy: { create: [{ field: "bio", visibility: "PRIVATE" }, { field: "location", visibility: "PRIVATE" }, { field: "currentLearning", visibility: "CONNECTIONS_ONLY" }, { field: "avatarUrl", visibility: "PUBLIC" }] },
        legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
      } }); userIds.push(user.id);
      const token = await sessions.createSessionToken({ userId: user.id, role: "USER", emailVerified: true, onboardingCompleted: true }); await sessions.persistSession(user.id, token); actors[actor] = { id: user.id, token };
    }
    for (const visibility of ["PUBLIC", "PRIVATE"] as const) {
      const skill = await prisma.skill.create({ data: { name: `${marker} ${visibility} skill`, slug: `${marker}-${visibility}`, category: "Engineering" } }); skillIds.push(skill.id);
      await prisma.userSkill.create({ data: { userId: actors.owner.id, skillId: skill.id, visibility } });
      const project = await prisma.project.create({ data: { creatorId: actors.owner.id, title: `${visibility} learning project`, description: `${visibility} project description`, slug: `${marker}-${visibility}`, visibility } }); projectIds.push(project.id);
      await prisma.userProject.create({ data: { userId: actors.owner.id, projectId: project.id, visibility } }); if (visibility === "PUBLIC") publicProjectId = project.id;
    }
    // Metadata fixture only: browser tests separately exercise actual encoded media bytes.
    const avatar = await prisma.storageObject.create({ data: { ownerId: actors.owner.id, purpose: "PROFILE_AVATAR", status: "ATTACHED", provider: "local", objectKey: `fixtures/${randomUUID()}.webp`, fileName: "profile.webp", mimeType: "image/webp", sizeBytes: 24, checksum: "a".repeat(64), width: 1, height: 1, sanitizerVersion: "fixture", attachedAt: now } }); avatarId = avatar.id; storageIds.push(avatar.id);
    await prisma.profile.update({ where: { userId: actors.owner.id }, data: { avatarStorageObjectId: avatar.id, avatarUrl: `/api/media/${avatar.id}` } });
  }, 30_000);

  afterEach(async () => {
    if (!prisma || userIds.length !== 3) return;
    await prisma.contentRestriction.deleteMany({ where: { removalActionId: { in: removalIds } } });
    await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    await prisma.connection.deleteMany({ where: { userAId: { in: userIds }, userBId: { in: userIds } } });
    await prisma.connectionRequest.deleteMany({ where: { senderId: { in: userIds }, receiverId: { in: userIds } } });
    await prisma.block.deleteMany({ where: { blockerId: { in: userIds }, blockedId: { in: userIds } } });
    await prisma.userPreference.update({ where: { userId: actors.owner.id }, data: { messagingPermission: "REQUESTS", defaultProfileVisibility: "PUBLIC" } });
    await prisma.profileFieldPrivacy.update({ where: { userId_field: { userId: actors.owner.id, field: "avatarUrl" } }, data: { visibility: "PUBLIC" } });
  });
  afterAll(async () => {
    if (!prisma) return;
    try {
      await prisma.contentRestriction.deleteMany({ where: { removalActionId: { in: removalIds } } }); await prisma.moderationAction.deleteMany({ where: { id: { in: removalIds } } });
      await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
      // The exact-reference delete trigger requires detaching fixture avatars first.
      await prisma.profile.updateMany({ where: { userId: { in: userIds }, avatarStorageObjectId: { in: storageIds } }, data: { avatarStorageObjectId: null, avatarUrl: null } });
      await prisma.storageObject.deleteMany({ where: { id: { in: storageIds } } });
      await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: userIds } }, { targetUserId: { in: userIds } }] } }); await prisma.analyticsEvent.deleteMany({ where: { userId: { in: userIds } } }); await prisma.aIRequest.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }); await prisma.project.deleteMany({ where: { id: { in: projectIds } } }); await prisma.skill.deleteMany({ where: { id: { in: skillIds } } });
    } finally { await prisma.$disconnect(); }
  }, 30_000);

  it("requires an authenticated session before exposing any profile or viewer context", async () => { await denied(null, "owner", 401); });

  it("gives self a non-connectable context while retaining private owner fields", async () => {
    const own = await read("owner"); expect(own.viewer).toEqual({ ...baseContext, isSelf: true });
    expect(own.profile).toMatchObject({ bio: "Owner-only planning context", city: "Bengaluru", currentLearning: "Connection-only research" }); expect(own.skills).toHaveLength(2);
    expect(own).not.toHaveProperty("passwordHash");
  });

  it("projects only public fields, skill links, project titles and permitted avatar metadata", async () => {
    const profile = await read(); expect(profile.viewer).toEqual({ ...baseContext, canRequest: true });
    expect(profile.profile).toMatchObject({ firstName: "owner", headline: "Public engineering experience", bio: null, city: null, country: null, currentLearning: null, currentFocus: "A public classroom prototype", avatarUrl: `/api/media/${avatarId}` });
    expect(profile.skills.map(({ skill }) => skill.name)).toEqual([`${marker} PUBLIC skill`]);
    expect(profile.projects).toHaveLength(1); expect(profile.projects[0]?.project).toMatchObject({ id: publicProjectId, title: "PUBLIC learning project", description: "PUBLIC project description" });
    expect(profile).not.toHaveProperty("email"); expect(profile).not.toHaveProperty("preference"); expect(profile).not.toHaveProperty("profilePrivacy");
  });

  it("removes the request action for members who do not accept unsolicited requests", async () => {
    await prisma.userPreference.update({ where: { userId: actors.owner.id }, data: { messagingPermission: "NOBODY" } });
    expect((await read()).viewer).toEqual(baseContext);
  });

  it("projects a real pending request in both directions after fresh API reads", async () => {
    const request = await pending(); expect(request.status).toBe("PENDING");
    expect((await read()).viewer).toEqual({ ...baseContext, connectionStatus: "PENDING_SENT", requestId: request.id });
    expect((await read("owner", "viewer")).viewer).toEqual({ ...baseContext, connectionStatus: "PENDING_RECEIVED", requestId: request.id });
    expect((await read("third")).viewer).toEqual({ ...baseContext, canRequest: true });
  });

  it("does not disclose a moderated pending request or invite a duplicate request", async () => {
    const request = await pending(); await restrict("CONNECTION_REQUEST", request.id);
    expect((await read()).viewer).toEqual(baseContext); expect((await read("owner", "viewer")).viewer).toEqual(baseContext);
  });

  it("returns the real accepted two-member conversation and only then exposes connections-only fields", async () => {
    const acceptedPair = await accepted();
    for (const [viewer, target] of [["viewer", "owner"], ["owner", "viewer"]] as const) {
      const profile = await read(viewer, target); expect(profile.viewer).toEqual({ ...baseContext, connectionStatus: "CONNECTED", conversationId: acceptedPair.conversationId });
      expect(profile.profile.currentLearning).toBe("Connection-only research"); expect(profile.profile.bio).toBeNull();
    }
    expect((await read("third")).profile.currentLearning).toBeNull();
    expect(await prisma.connectionRequest.findUnique({ where: { id: acceptedPair.requestId } })).toMatchObject({ status: "ACCEPTED" });
  });

  it("retains connected status but withholds ended, left, ambiguous and moderated chat identifiers", async () => {
    const { conversationId } = await accepted(); const connected = { ...baseContext, connectionStatus: "CONNECTED", conversationId: null };
    await prisma.conversation.update({ where: { id: conversationId }, data: { status: "ENDED" } }); expect((await read()).viewer).toEqual(connected);
    await prisma.conversation.update({ where: { id: conversationId }, data: { status: "ACTIVE" } });
    await prisma.conversationParticipant.updateMany({ where: { conversationId, userId: actors.viewer.id }, data: { status: "LEFT" } }); expect((await read()).viewer).toEqual(connected);
    await prisma.conversationParticipant.updateMany({ where: { conversationId, userId: actors.viewer.id }, data: { status: "ACTIVE" } });
    const third = await prisma.conversationParticipant.create({ data: { conversationId, userId: actors.third.id, status: "ACTIVE" } }); expect((await read()).viewer).toEqual(connected);
    await prisma.conversationParticipant.delete({ where: { id: third.id } }); await restrict("CONVERSATION", conversationId); expect((await read()).viewer).toEqual(connected);
  });

  it("denies the complete profile for either direction of blocking", async () => {
    for (const [blockerId, blockedId] of [[actors.viewer.id, actors.owner.id], [actors.owner.id, actors.viewer.id]]) {
      const block = await prisma.block.create({ data: { blockerId: blockerId!, blockedId: blockedId! } }); await denied("viewer", "owner"); await prisma.block.delete({ where: { id: block.id } });
    }
  });

  it("denies removed users and profiles before returning any relationship identifiers", async () => {
    await accepted(); const removedUser = await restrict("USER", actors.owner.id); await denied("viewer", "owner");
    await prisma.contentRestriction.delete({ where: { id: removedUser.id } });
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: actors.owner.id }, select: { id: true } }); await restrict("PROFILE", profile.id); await denied("viewer", "owner");
  });

  it("revokes visible avatar metadata for private fields and removed storage objects", async () => {
    await prisma.profileFieldPrivacy.update({ where: { userId_field: { userId: actors.owner.id, field: "avatarUrl" } }, data: { visibility: "PRIVATE" } }); expect((await read()).profile.avatarUrl).toBeNull();
    await prisma.profileFieldPrivacy.update({ where: { userId_field: { userId: actors.owner.id, field: "avatarUrl" } }, data: { visibility: "PUBLIC" } }); await restrict("STORAGE_OBJECT", avatarId); expect((await read()).profile.avatarUrl).toBeNull();
  });

  it.each([
    { projectVisibility: "PRIVATE", linkVisibility: "PUBLIC" },
    { projectVisibility: "MATCHING_ONLY", linkVisibility: "PUBLIC" },
    { projectVisibility: "PUBLIC", linkVisibility: "PRIVATE" },
  ] as const)("intersects project visibility $projectVisibility with member-link visibility $linkVisibility", async ({ projectVisibility, linkVisibility }) => {
    const project = await prisma.project.create({ data: { creatorId: actors.owner.id, slug: `${marker}-${randomUUID()}`, title: "A separately restricted project", description: "This project must not be published through another profile link.", visibility: projectVisibility } }); projectIds.push(project.id);
    try {
      await prisma.userProject.create({ data: { userId: actors.owner.id, projectId: project.id, visibility: linkVisibility } });
      const outsider = await read(); expect(outsider.projects.map(({ project: row }) => row.id)).not.toContain(project.id);
      await accepted(); const connected = await read(); expect(connected.projects.map(({ project: row }) => row.id)).not.toContain(project.id);
      expect(JSON.stringify(connected.projects)).not.toContain("A separately restricted project");
    } finally { await prisma.project.delete({ where: { id: project.id } }); }
  });

  it("requires the creator's active connection for a connections-only project rather than just the member's", async () => {
    const project = await prisma.project.create({ data: { creatorId: actors.third.id, slug: `${marker}-${randomUUID()}`, title: "Creator-controlled collaboration", description: "A third person's project linked from the profile owner.", visibility: "CONNECTIONS_ONLY" } }); projectIds.push(project.id);
    try {
      await prisma.userProject.create({ data: { userId: actors.owner.id, projectId: project.id, visibility: "PUBLIC" } });
      await accepted(); expect((await read()).projects.map(({ project: row }) => row.id)).not.toContain(project.id);
      const creatorConnection = await accepted("viewer", "third");
      expect((await read()).projects.map(({ project: row }) => row.id)).toContain(project.id);
      await prisma.connection.update({ where: { id: creatorConnection.connectionId }, data: { status: "ENDED" } });
      expect((await read()).projects.map(({ project: row }) => row.id)).not.toContain(project.id);
    } finally { await prisma.project.delete({ where: { id: project.id } }); }
  });
});
