import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = Boolean(testDatabaseUrl && process.env.DATABASE_URL === testDatabaseUrl && new URL(testDatabaseUrl).pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(testDatabaseUrl).hostname));
if (testDatabaseUrl && !guarded) throw new Error("Journey integration requires the exact opted-in loopback nexus_test database.");

type Actor = "owner" | "connected" | "outsider";
type Handler = (request: NextRequest, context: { params: Promise<{ id: string; postId: string }> }) => Promise<Response>;
type Post = { id: string; journeyId: string; authorId: string; sanitizedBody: string; progress: number | null; createdAt: string; updatedAt: string };
type Journey = { id: string; title: string; description: string; type: string; visibility: string; status: string; completedAt: string | null; isOwner: boolean; posts: Post[]; postsNextCursor: string | null; followers: { userId: string }[]; _count: { posts: number; followers: number }; user: { id: string; profile: { firstName: string | null; lastName: string | null; headline: string | null; avatarUrl: string | null } } };
type Page = { journeys: Journey[]; nextCursor: string | null };

describe.skipIf(!guarded)("Journey API lifecycle, history and privacy persistence", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let service: typeof import("@/server/services/journey-service");
  let directoryRoute: typeof import("@/app/api/journeys/route");
  let detailRoute: typeof import("@/app/api/journeys/[id]/route");
  let historyRoute: typeof import("@/app/api/journeys/[id]/posts/route");
  let postRoute: typeof import("@/app/api/journeys/[id]/posts/[postId]/route");
  let followRoute: typeof import("@/app/api/journeys/[id]/follow/route");
  const marker = `journeys-backend-${randomUUID()}`;
  const actors = {} as Record<Actor, { id: string; token: string }>;
  const userIds: string[] = [];
  const journeyIds: string[] = [];
  const removalIds: string[] = [];
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;

  function invoke(handler: Handler, actor: Actor | null, method: string, path: string, id = "", body?: unknown, postId = "", requestOrigin = origin) {
    const headers = new Headers({ origin: requestOrigin, "content-type": "application/json" });
    if (actor) headers.set("cookie", `nexus_session=${actors[actor].token}`);
    return handler(new NextRequest(new URL(path, origin), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({ id, postId }) });
  }
  async function success<T>(response: Response, status = 200): Promise<T> {
    const envelope = await response.json() as { data: T; error?: { code: string; message: string } };
    expect(response.status, JSON.stringify(envelope.error)).toBe(status);
    return envelope.data;
  }
  async function failure(response: Response, status: number, code?: string) {
    const envelope = await response.json() as { error?: { code: string; message: string } };
    expect(response.status, JSON.stringify(envelope.error)).toBe(status);
    expect(envelope.error).toBeDefined();
    if (code) expect(envelope.error?.code).toBe(code);
  }
  async function fixture(visibility: "PUBLIC" | "PRIVATE" | "CONNECTIONS_ONLY" | "MATCHING_ONLY" = "PUBLIC") {
    const id = randomUUID(); journeyIds.push(id);
    return prisma.journey.create({ data: { id, userId: actors.owner.id, slug: `${marker}-${id}`, title: `${marker} ${id}`, description: "A disposable learning journey with useful and carefully shared progress.", type: "LEARNING", visibility } });
  }
  async function directory(actor: Actor, filters: Record<string, string>) {
    return success<Page>(await invoke(directoryRoute.GET, actor, "GET", `/api/journeys?${new URLSearchParams(filters)}`));
  }
  async function read(id: string, actor: Actor = "owner") {
    return (await success<{ journey: Journey }>(await invoke(detailRoute.GET, actor, "GET", `/api/journeys/${id}`, id))).journey;
  }
  async function add(id: string, body = "Finished a useful prototype and learned from the first round of feedback.", progress: number | null = 35) {
    return (await success<{ post: Post }>(await invoke(historyRoute.POST, "owner", "POST", `/api/journeys/${id}/posts`, id, { body, progress }), 201)).post;
  }
  async function restrict(subjectType: "JOURNEY" | "JOURNEY_POST" | "USER", subjectId: string) {
    const action = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType, subjectId, reason: "Disposable Journey moderation fixture" } });
    removalIds.push(action.id);
    return prisma.contentRestriction.create({ data: { subjectType, subjectId, removalActionId: action.id } });
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    service = await import("@/server/services/journey-service");
    directoryRoute = await import("@/app/api/journeys/route");
    detailRoute = await import("@/app/api/journeys/[id]/route");
    historyRoute = await import("@/app/api/journeys/[id]/posts/route");
    postRoute = await import("@/app/api/journeys/[id]/posts/[postId]/route");
    followRoute = await import("@/app/api/journeys/[id]/follow/route");
    const sessions = await import("@/lib/auth/session");
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(documents).toHaveLength(2);
    const now = new Date();
    for (const actor of ["owner", "connected", "outsider"] as const) {
      const user = await prisma.user.create({ data: {
        email: `${marker}-${actor}@nexus.test`, referralCode: `${marker}-${actor}`, emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: actor, lastName: "Journey fixture", headline: "A private member headline" } }, preference: { create: { defaultProfileVisibility: "CONNECTIONS_ONLY" } },
        legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
      } });
      userIds.push(user.id);
      const token = await sessions.createSessionToken({ userId: user.id, role: "USER", emailVerified: true, onboardingCompleted: true });
      await sessions.persistSession(user.id, token);
      actors[actor] = { id: user.id, token };
    }
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.contentRestriction.deleteMany({ where: { removalActionId: { in: removalIds } } });
    await prisma.moderationAction.deleteMany({ where: { id: { in: removalIds } } });
    await prisma.journey.deleteMany({ where: { id: { in: journeyIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 30_000);

  it("creates actual sanitized records and edits metadata without resetting private visibility", async () => {
    const data = await success<{ journey: Journey }>(await invoke(directoryRoute.POST, "owner", "POST", "/api/journeys", "", { title: "<b>Learn distributed systems</b>", description: "Understand real failure modes and build a useful working prototype.", type: "LEARNING", visibility: "PRIVATE" }), 201);
    journeyIds.push(data.journey.id);
    expect(data.journey).toMatchObject({ title: "Learn distributed systems", visibility: "PRIVATE", isOwner: true, posts: [], postsNextCursor: null });
    const updated = await success<{ journey: Journey }>(await invoke(detailRoute.PATCH, "owner", "PATCH", `/api/journeys/${data.journey.id}`, data.journey.id, { title: "Learn resilient distributed systems" }));
    expect(updated.journey).toMatchObject({ id: data.journey.id, visibility: "PRIVATE", title: "Learn resilient distributed systems" });
    expect(await prisma.journey.findUnique({ where: { id: data.journey.id } })).toMatchObject({ visibility: "PRIVATE", title: updated.journey.title });
    expect(await prisma.auditLog.count({ where: { actorId: actors.owner.id, entityId: data.journey.id, action: { in: ["JOURNEY_CREATED", "JOURNEY_UPDATED"] } } })).toBe(2);
    await failure(await invoke(detailRoute.GET, "outsider", "GET", `/api/journeys/${data.journey.id}`, data.journey.id), 404);
  });

  it("keeps completion separate from progress and supports edits, deletion and reopening", async () => {
    const journey = await fixture(); const post = await add(journey.id);
    const complete = await success<{ journey: Journey }>(await invoke(detailRoute.PATCH, "owner", "PATCH", `/api/journeys/${journey.id}`, journey.id, { completed: true }));
    expect(complete.journey).toMatchObject({ status: "COMPLETED", completedAt: expect.any(String) });
    expect(complete.journey.posts[0]?.progress).toBe(35);
    await failure(await invoke(historyRoute.POST, "owner", "POST", `/api/journeys/${journey.id}/posts`, journey.id, { body: "This should wait until the Journey has been reopened." }), 409);
    const changed = await success<{ post: Post }>(await invoke(postRoute.PATCH, "owner", "PATCH", `/api/journeys/${journey.id}/posts/${post.id}`, journey.id, { body: "Corrected my prior progress without inventing a percentage.", progress: null }, post.id));
    expect(changed.post).toMatchObject({ id: post.id, journeyId: journey.id, progress: null });
    expect(changed.post).not.toHaveProperty("body");
    expect(await prisma.journeyPost.findUnique({ where: { id: post.id } })).toMatchObject({ progress: null });
    expect(await success(await invoke(postRoute.DELETE, "owner", "DELETE", `/api/journeys/${journey.id}/posts/${post.id}`, journey.id, undefined, post.id))).toEqual({ deleted: true, id: post.id });
    expect(await prisma.journeyPost.findUnique({ where: { id: post.id } })).toBeNull();
    const reopened = await success<{ journey: Journey }>(await invoke(detailRoute.PATCH, "owner", "PATCH", `/api/journeys/${journey.id}`, journey.id, { completed: false }));
    expect(reopened.journey).toMatchObject({ status: "ACTIVE", completedAt: null, posts: [] });
    expect((await add(journey.id, "Started a new learning milestone after reopening.", 40)).progress).toBe(40);
  });

  it("checks owner authorization, post association, sessions, CSRF and strict validation", async () => {
    const first = await fixture(); const second = await fixture(); const post = await add(first.id);
    await failure(await invoke(detailRoute.GET, null, "GET", `/api/journeys/${first.id}`, first.id), 401);
    await failure(await invoke(detailRoute.PATCH, "outsider", "PATCH", `/api/journeys/${first.id}`, first.id, { title: "Unauthorized replacement" }), 403);
    await failure(await invoke(historyRoute.POST, "outsider", "POST", `/api/journeys/${first.id}/posts`, first.id, { body: "I must not publish another person's progress." }), 403);
    await failure(await invoke(postRoute.PATCH, "outsider", "PATCH", `/api/journeys/${first.id}/posts/${post.id}`, first.id, { body: "An unauthorized edit." }, post.id), 403);
    await failure(await invoke(postRoute.DELETE, "outsider", "DELETE", `/api/journeys/${first.id}/posts/${post.id}`, first.id, undefined, post.id), 403);
    await failure(await invoke(postRoute.DELETE, "owner", "DELETE", `/api/journeys/${second.id}/posts/${post.id}`, second.id, undefined, post.id), 404);
    await failure(await invoke(detailRoute.PATCH, "owner", "PATCH", `/api/journeys/${first.id}`, first.id, { completed: true }, "", "https://untrusted.example"), 400, "BAD_REQUEST");
    await failure(await invoke(historyRoute.POST, "owner", "POST", `/api/journeys/${first.id}/posts`, first.id, { body: "<b></b>", progress: 101 }), 422);
    await failure(await invoke(detailRoute.PATCH, "owner", "PATCH", `/api/journeys/${first.id}`, first.id, { userId: actors.outsider.id }), 422);
    await failure(await invoke(directoryRoute.GET, "owner", "GET", "/api/journeys?status=unknown"), 422);
    expect(await prisma.journeyPost.findUnique({ where: { id: post.id } })).not.toBeNull();
  });

  it("requires an accepted active connection and permits unfollow after access is revoked", async () => {
    const journey = await fixture("CONNECTIONS_ONLY"); await add(journey.id);
    const pending = await prisma.connectionRequest.create({ data: { senderId: actors.connected.id, receiverId: actors.owner.id, relationshipType: "COLLABORATION", reason: "A pending request must not reveal protected Journey progress." } });
    await failure(await invoke(detailRoute.GET, "connected", "GET", `/api/journeys/${journey.id}`, journey.id), 404);
    await failure(await invoke(followRoute.POST, "connected", "POST", `/api/journeys/${journey.id}/follow`, journey.id), 404);
    expect((await directory("connected", { q: journey.title })).journeys).toEqual([]);
    const [userAId, userBId] = [actors.owner.id, actors.connected.id].sort() as [string, string];
    const connection = await prisma.connection.create({ data: { userAId, userBId, requestId: pending.id, relationshipType: "COLLABORATION" } });
    try {
      const detail = await read(journey.id, "connected");
      expect(detail).toMatchObject({ isOwner: false, user: { profile: { firstName: "owner", headline: "A private member headline" } } });
      const followed = await success<{ follower: { journeyId: string; userId: string; createdAt: string } }>(await invoke(followRoute.POST, "connected", "POST", `/api/journeys/${journey.id}/follow`, journey.id));
      expect(followed.follower).toMatchObject({ journeyId: journey.id, userId: actors.connected.id, createdAt: expect.any(String) });
      await prisma.connection.update({ where: { id: connection.id }, data: { status: "ENDED", endedAt: new Date() } });
      await failure(await invoke(detailRoute.GET, "connected", "GET", `/api/journeys/${journey.id}`, journey.id), 404);
      await failure(await invoke(historyRoute.GET, "connected", "GET", `/api/journeys/${journey.id}/posts`, journey.id), 404);
      expect((await directory("connected", { q: journey.title, view: "following" })).journeys).toEqual([]);
      expect(await success(await invoke(followRoute.DELETE, "connected", "DELETE", `/api/journeys/${journey.id}/follow`, journey.id))).toEqual({ following: false });
      expect(await prisma.journeyFollower.count({ where: { journeyId: journey.id } })).toBe(0);
    } finally { await prisma.connection.delete({ where: { id: connection.id } }); await prisma.connectionRequest.delete({ where: { id: pending.id } }); }
  });

  it("protects identities independently from public content and hides content on either-direction blocking", async () => {
    const journey = await fixture(); await add(journey.id);
    const publicContent = await read(journey.id, "outsider");
    expect(publicContent.user.profile).toEqual({ firstName: null, lastName: null, headline: null, avatarUrl: null });
    expect(publicContent.posts).toHaveLength(1);
    expect(publicContent.user).not.toHaveProperty("preference");
    expect(publicContent.user).not.toHaveProperty("connectionsAsA");
    for (const [blockerId, blockedId] of [[actors.owner.id, actors.outsider.id], [actors.outsider.id, actors.owner.id]]) {
      const block = await prisma.block.create({ data: { blockerId: blockerId!, blockedId: blockedId! } });
      try {
        expect((await directory("outsider", { q: journey.title })).journeys).toEqual([]);
        await failure(await invoke(detailRoute.GET, "outsider", "GET", `/api/journeys/${journey.id}`, journey.id), 404);
        await failure(await invoke(historyRoute.GET, "outsider", "GET", `/api/journeys/${journey.id}/posts`, journey.id), 404);
        await failure(await invoke(followRoute.POST, "outsider", "POST", `/api/journeys/${journey.id}/follow`, journey.id), 404);
      } finally { await prisma.block.delete({ where: { id: block.id } }); }
    }
  });

  it("excludes restricted parents, authors and progress from reads, counts and owner mutations", async () => {
    const journey = await fixture(); const visible = await add(journey.id); const hidden = await add(journey.id);
    const postRestriction = await restrict("JOURNEY_POST", hidden.id);
    const detail = await read(journey.id, "outsider");
    expect(detail.posts.map(({ id }) => id)).toEqual([visible.id]); expect(detail._count.posts).toBe(1);
    const history = await success<{ posts: Post[] }>(await invoke(historyRoute.GET, "outsider", "GET", `/api/journeys/${journey.id}/posts`, journey.id));
    expect(history.posts.map(({ id }) => id)).toEqual([visible.id]);
    await failure(await invoke(postRoute.DELETE, "owner", "DELETE", `/api/journeys/${journey.id}/posts/${hidden.id}`, journey.id, undefined, hidden.id), 404);
    await prisma.contentRestriction.delete({ where: { id: postRestriction.id } });
    for (const [type, id] of [["JOURNEY", journey.id], ["USER", actors.owner.id]] as const) {
      const removal = await restrict(type, id);
      try {
        expect((await directory("outsider", { q: journey.title })).journeys).toEqual([]);
        await failure(await invoke(detailRoute.GET, "outsider", "GET", `/api/journeys/${journey.id}`, journey.id), 404);
        await failure(await invoke(historyRoute.GET, "outsider", "GET", `/api/journeys/${journey.id}/posts`, journey.id), 404);
        if (type === "JOURNEY") await failure(await invoke(historyRoute.POST, "owner", "POST", `/api/journeys/${journey.id}/posts`, journey.id, { body: "Removed parent content cannot receive new progress." }), 404);
      } finally { await prisma.contentRestriction.delete({ where: { id: removal.id } }); }
    }
  });

  it("holds unsafe create and edit drafts without replacing published content", async () => {
    const journey = await fixture(); const post = await add(journey.id);
    const unsafe = "password: TEST_ONLY_NOT_A_REAL_CREDENTIAL";
    await failure(await invoke(directoryRoute.POST, "owner", "POST", "/api/journeys", "", { title: "Unsafe draft", description: unsafe, type: "LEARNING", visibility: "PUBLIC" }), 422, "CONTENT_HELD");
    await failure(await invoke(detailRoute.PATCH, "owner", "PATCH", `/api/journeys/${journey.id}`, journey.id, { description: unsafe }), 422, "CONTENT_HELD");
    await failure(await invoke(historyRoute.POST, "owner", "POST", `/api/journeys/${journey.id}/posts`, journey.id, { body: unsafe }), 422, "CONTENT_HELD");
    await failure(await invoke(postRoute.PATCH, "owner", "PATCH", `/api/journeys/${journey.id}/posts/${post.id}`, journey.id, { body: unsafe }, post.id), 422, "CONTENT_HELD");
    expect(await prisma.journey.findUnique({ where: { id: journey.id } })).toMatchObject({ description: journey.description });
    expect(await prisma.journeyPost.findUnique({ where: { id: post.id } })).toMatchObject({ sanitizedBody: post.sanitizedBody });
    expect(await prisma.journey.count({ where: { userId: actors.owner.id, title: "Unsafe draft" } })).toBe(0);
  });

  it("paginates equal-date directory rows without gaps and scopes signed cursors to filters and users", async () => {
    const createdAt = new Date(Date.now() - 1_000);
    const ids = Array.from({ length: 5 }, (_, index) => `${marker}-page-${index}`); journeyIds.push(...ids);
    await prisma.journey.createMany({ data: ids.map((id, index) => ({ id, userId: actors.owner.id, slug: id, title: `${marker} equal-date`, description: "A stable pagination fixture for real journey discovery.", type: "PROJECT" as const, visibility: "PUBLIC" as const, createdAt, status: index === 0 ? "COMPLETED" as const : "ACTIVE" as const, completedAt: index === 0 ? createdAt : null })) });
    const filters = { q: `${marker} equal-date`, type: "PROJECT", limit: "2" };
    const first = await directory("owner", filters); const second = await directory("owner", { ...filters, cursor: first.nextCursor! }); const third = await directory("owner", { ...filters, cursor: second.nextCursor! });
    expect([...first.journeys, ...second.journeys, ...third.journeys].map(({ id }) => id)).toEqual([...ids].reverse());
    expect(third.nextCursor).toBeNull();
    expect((await directory("owner", { ...filters, limit: "50", status: "active" })).journeys).toHaveLength(4);
    expect((await directory("owner", { ...filters, status: "completed" })).journeys.map(({ id }) => id)).toEqual([ids[0]]);
    expect((await directory("outsider", { ...filters, view: "mine" })).journeys).toEqual([]);
    for (const [actor, changes] of [["owner", { status: "active" }], ["outsider", {}], ["owner", { q: "changed" }], ["owner", { cursor: `${first.nextCursor}x` }]] as const) {
      await failure(await invoke(directoryRoute.GET, actor, "GET", `/api/journeys?${new URLSearchParams({ ...filters, cursor: first.nextCursor!, ...changes })}`), 400);
    }
    expect(await service.listJourneys(actors.owner.id, 3)).toHaveLength(3);
  });

  it("continues a twenty-item detail snapshot with scoped history and no duplicate updates", async () => {
    const journey = await fixture(); const other = await fixture(); const createdAt = new Date(Date.now() - 1_000);
    const ids = Array.from({ length: 21 }, (_, index) => `${journey.id}-post-${String(index).padStart(2, "0")}`);
    await prisma.journeyPost.createMany({ data: ids.map((id) => ({ id, journeyId: journey.id, authorId: actors.owner.id, body: "Legacy raw text must not enter projected responses.", sanitizedBody: "A useful published progress update.", createdAt })) });
    const detail = await read(journey.id);
    expect(detail.posts).toHaveLength(20); expect(detail._count.posts).toBe(21); expect(detail.postsNextCursor).toEqual(expect.any(String));
    expect(detail.posts[0]).not.toHaveProperty("body");
    const rest = await success<{ posts: Post[]; nextCursor: string | null }>(await invoke(historyRoute.GET, "owner", "GET", `/api/journeys/${journey.id}/posts?cursor=${detail.postsNextCursor}`, journey.id));
    expect([...detail.posts, ...rest.posts].map(({ id }) => id)).toEqual([...ids].reverse()); expect(rest.nextCursor).toBeNull();
    await failure(await invoke(historyRoute.GET, "owner", "GET", `/api/journeys/${other.id}/posts?cursor=${detail.postsNextCursor}`, other.id), 400);
    await failure(await invoke(historyRoute.GET, "outsider", "GET", `/api/journeys/${journey.id}/posts?cursor=${detail.postsNextCursor}`, journey.id), 400);
  });

  it("persists idempotent follows for completed journeys and a real following directory", async () => {
    const journey = await fixture();
    await prisma.journey.update({ where: { id: journey.id }, data: { status: "COMPLETED", completedAt: new Date() } });
    for (let attempt = 0; attempt < 2; attempt += 1) await success(await invoke(followRoute.POST, "outsider", "POST", `/api/journeys/${journey.id}/follow`, journey.id));
    expect(await prisma.journeyFollower.count({ where: { journeyId: journey.id, userId: actors.outsider.id } })).toBe(1);
    expect((await directory("outsider", { q: journey.title, view: "following" })).journeys.map(({ id }) => id)).toEqual([journey.id]);
    await failure(await invoke(followRoute.POST, "owner", "POST", `/api/journeys/${journey.id}/follow`, journey.id), 400);
    await success(await invoke(followRoute.DELETE, "outsider", "DELETE", `/api/journeys/${journey.id}/follow`, journey.id));
    expect((await directory("outsider", { q: journey.title, view: "following" })).journeys).toEqual([]);
  });
});
