import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = Boolean(testDatabaseUrl && process.env.DATABASE_URL === testDatabaseUrl && new URL(testDatabaseUrl).pathname === "/nexus_test" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(testDatabaseUrl).hostname));
if (testDatabaseUrl && !guarded) throw new Error("Circle discussion API tests require the exact opted-in loopback nexus_test database.");

type Actor = "owner" | "author" | "reader" | "moderator" | "outsider";
type Handler = (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>;
type PostDto = {
  id: string; title: string | null; sanitizedBody: string; type: string; editedAt: string | null;
  isPinned: boolean; isLocked: boolean; isResolved: boolean; saved: boolean;
  reaction: { count: number; active: boolean }; viewer: { canEdit: boolean; canDelete: boolean; canModerate: boolean; canComment: boolean };
  author: { profile: { firstName: string | null; lastName: string | null } };
};
type CommentDto = { id: string; postId: string; parentId: string | null; sanitizedBody: string; editedAt: string | null; reaction: { count: number; active: boolean }; _count: { replies: number } };

describe.skipIf(!guarded)("Circle discussion API persistence and authorization", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let community: typeof import("@/server/services/community-service");
  let postsRoute: typeof import("@/app/api/circles/[id]/posts/route");
  let postRoute: typeof import("@/app/api/circle-posts/[id]/route");
  let commentsRoute: typeof import("@/app/api/circle-posts/[id]/comments/route");
  let commentRoute: typeof import("@/app/api/circle-comments/[id]/route");
  let postReaction: typeof import("@/app/api/circle-posts/[id]/reaction/route");
  let commentReaction: typeof import("@/app/api/circle-comments/[id]/reaction/route");
  let saveRoute: typeof import("@/app/api/circle-posts/[id]/save/route");
  let reportsRoute: typeof import("@/app/api/reports/route");
  let notificationsRoute: typeof import("@/app/api/notifications/route");
  const marker = `circle-discussion-api-${randomUUID()}`;
  const userIds: string[] = [];
  const removalActionIds: string[] = [];
  const actors = {} as Record<Actor, { id: string; token: string }>;
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;

  async function invoke(handler: Handler, actor: Actor | null, method: string, path: string, id: string, body?: unknown, requestOrigin = origin) {
    const headers = new Headers({ origin: requestOrigin, "content-type": "application/json" });
    if (actor) headers.set("cookie", `nexus_session=${actors[actor].token}`);
    const request = new NextRequest(new URL(path, origin), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return handler(request, { params: Promise.resolve({ id }) });
  }
  async function success<T>(response: Response, status = 200): Promise<T> {
    const envelope = await response.json() as { data: T; error?: { code: string; message: string } };
    expect(response.status, JSON.stringify(envelope.error)).toBe(status);
    return envelope.data;
  }
  async function failure(response: Response, status: number, code?: string) {
    expect(response.status).toBe(status);
    const envelope = await response.json() as { error?: { code?: string } };
    expect(envelope.error).toBeDefined();
    if (code) expect(envelope.error?.code).toBe(code);
  }
  async function fixture(visibility: "PUBLIC" | "INVITE_ONLY" = "PUBLIC") {
    const circle = await community.createCircle(actors.owner.id, { name: `Discussion fixture ${randomUUID().slice(0, 8)}`, description: "A disposable community to verify useful discussion features and privacy.", rules: "Be constructive and protect private member context.", category: "Engineering", visibility, tags: [] });
    await prisma.circleMember.createMany({ data: ["author", "reader", "moderator"].map((actor) => ({ circleId: circle.id, userId: actors[actor as Actor].id, status: "ACTIVE" as const, role: actor === "moderator" ? "MODERATOR" as const : "MEMBER" as const })) });
    await prisma.circle.update({ where: { id: circle.id }, data: { memberCount: 4 } });
    return circle.id;
  }
  async function createPost(circleId: string, actor: Actor = "author", overrides: { type?: "QUESTION" | "DISCUSSION" | "UPDATE"; title?: string; body?: string } = {}) {
    return (await success<{ post: PostDto }>(await invoke(postsRoute.POST, actor, "POST", `/api/circles/${circleId}/posts`, circleId, { type: "QUESTION", title: "A practical engineering question", body: "How can we make reviews more useful for new contributors?", ...overrides }), 201)).post;
  }
  async function createComment(postId: string, actor: Actor = "reader", body = "Start by clarifying the goal and sharing concrete examples.", parentId?: string) {
    return (await success<{ comment: CommentDto }>(await invoke(commentsRoute.POST, actor, "POST", `/api/circle-posts/${postId}/comments`, postId, { body, ...(parentId ? { parentId } : {}) }), 201)).comment;
  }
  async function readPost(postId: string, actor: Actor = "reader") {
    return (await success<{ post: PostDto }>(await invoke(postRoute.GET, actor, "GET", `/api/circle-posts/${postId}`, postId))).post;
  }

  type ElevatedRequest = (handler: Handler, method: string, path: string, id: string, body?: unknown) => Promise<Response>;
  async function withElevatedOwner(operation: (request: ElevatedRequest) => Promise<void>) {
    const previous = await prisma.user.findUniqueOrThrow({ where: { id: actors.owner.id }, select: { role: true, passwordHash: true } });
    const password = `Circle-guarded-${randomUUID()}-9!`;
    const { hashPassword } = await import("@/lib/auth/password");
    await prisma.user.update({ where: { id: actors.owner.id }, data: { role: "ADMIN", passwordHash: await hashPassword(password) } });
    try {
      const stepUp = await import("@/app/api/admin/step-up/route");
      const response = await invoke(stepUp.POST, "owner", "POST", "/api/admin/step-up", "", { password, scopes: ["MODERATION_WRITE"] });
      await success(response);
      const elevationCookie = response.headers.get("set-cookie")?.split(";", 1)[0];
      if (!elevationCookie?.startsWith("nexion_admin_step_up=")) throw new Error("Administrator step-up cookie was not issued");
      await operation(async (handler, method, path, id, body) => {
        const request = new NextRequest(new URL(path, origin), { method, headers: { origin, "content-type": "application/json", cookie: `nexus_session=${actors.owner.token}; ${elevationCookie}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return handler(request, { params: Promise.resolve({ id }) });
      });
    } finally {
      await prisma.adminElevation.deleteMany({ where: { userId: actors.owner.id } });
      await prisma.user.update({ where: { id: actors.owner.id }, data: previous });
    }
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    community = await import("@/server/services/community-service");
    postsRoute = await import("@/app/api/circles/[id]/posts/route");
    postRoute = await import("@/app/api/circle-posts/[id]/route");
    commentsRoute = await import("@/app/api/circle-posts/[id]/comments/route");
    commentRoute = await import("@/app/api/circle-comments/[id]/route");
    postReaction = await import("@/app/api/circle-posts/[id]/reaction/route");
    commentReaction = await import("@/app/api/circle-comments/[id]/reaction/route");
    saveRoute = await import("@/app/api/circle-posts/[id]/save/route");
    reportsRoute = await import("@/app/api/reports/route");
    notificationsRoute = await import("@/app/api/notifications/route");
    const sessions = await import("@/lib/auth/session");
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(documents).toHaveLength(2);
    const now = new Date();
    for (const actor of ["owner", "author", "reader", "moderator", "outsider"] as const) {
      const user = await prisma.user.create({ data: {
        email: `${marker}-${actor}@nexus.test`, referralCode: `${marker}-${actor}`, emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: actor, lastName: "Discussion fixture" } },
        preference: { create: { defaultProfileVisibility: actor === "author" ? "PRIVATE" : "PUBLIC" } },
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
    // FK SetNull alone would retain claimedAt and violate the claim-shape
    // invariant when disposing the fixture reviewer after a resolved case.
    await prisma.moderationReview.updateMany({ where: { assignedToId: { in: userIds }, status: "CLAIMED" }, data: { assignedToId: null, claimedAt: null, status: "OPEN" } });
    await prisma.moderationReview.updateMany({ where: { assignedToId: { in: userIds } }, data: { assignedToId: null, claimedAt: null } });
    if (removalActionIds.length) {
      await prisma.contentRestriction.deleteMany({ where: { removalActionId: { in: removalActionIds } } });
      await prisma.moderationReview.updateMany({ where: { resolutionActionId: { in: removalActionIds } }, data: { resolutionActionId: null } });
      await prisma.moderationAppealToken.deleteMany({ where: { actionId: { in: removalActionIds } } });
      await prisma.moderationAction.deleteMany({ where: { id: { in: removalActionIds } } });
    }
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 30_000);

  it("persists authored edits and projects permissions without exposing private identity", async () => {
    const circleId = await fixture();
    const post = await createPost(circleId);
    expect(await readPost(post.id, "reader")).toMatchObject({ viewer: { canEdit: false, canDelete: false, canModerate: false, canComment: true }, author: { profile: { firstName: null, lastName: null } } });
    expect(await readPost(post.id, "author")).toMatchObject({ viewer: { canEdit: true, canDelete: true } });
    const edited = await success<{ post: PostDto }>(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${post.id}`, post.id, { title: "A clearer question", body: "What specific review practice helps a new contributor improve?" }));
    expect(edited.post.editedAt).not.toBeNull();
    expect(await readPost(post.id)).toMatchObject({ title: "A clearer question", sanitizedBody: "What specific review practice helps a new contributor improve?" });
    expect(await prisma.circlePost.findUnique({ where: { id: post.id } })).toMatchObject({ title: "A clearer question", body: "What specific review practice helps a new contributor improve?" });
  });

  it("restricts text edits to authors and allows deletion by active Circle moderators", async () => {
    const post = await createPost(await fixture());
    for (const actor of ["reader", "moderator", "owner"] as const) await failure(await invoke(postRoute.PATCH, actor, "PATCH", `/api/circle-posts/${post.id}`, post.id, { body: "An unauthorized replacement of another person's words." }), 403);
    await failure(await invoke(postRoute.DELETE, "reader", "DELETE", `/api/circle-posts/${post.id}`, post.id), 403);
    expect(await success(await invoke(postRoute.DELETE, "moderator", "DELETE", `/api/circle-posts/${post.id}`, post.id))).toEqual({ deleted: true, id: post.id });
    expect(await prisma.circlePost.findUnique({ where: { id: post.id } })).toBeNull();
    await failure(await invoke(postRoute.GET, "author", "GET", `/api/circle-posts/${post.id}`, post.id), 404);
  });

  it("keeps reactions idempotent and personal saves separate across users", async () => {
    const circleId = await fixture();
    const post = await createPost(circleId);
    for (let attempt = 0; attempt < 2; attempt++) expect(await success(await invoke(postReaction.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/reaction`, post.id, { active: true }))).toMatchObject({ reaction: { count: 1, active: true } });
    const concurrent = await Promise.all([1, 2].map(() => invoke(postReaction.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/reaction`, post.id, { active: true })));
    for (const response of concurrent) expect(await success(response)).toMatchObject({ reaction: { count: 1, active: true } });
    expect(await readPost(post.id, "reader")).toMatchObject({ reaction: { count: 1, active: true } });
    expect(await readPost(post.id, "author")).toMatchObject({ reaction: { count: 1, active: false } });
    await success(await invoke(saveRoute.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/save`, post.id, { saved: true }));
    await success(await invoke(saveRoute.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/save`, post.id, { saved: true }));
    const saved = await success<{ posts: PostDto[] }>(await invoke(postsRoute.GET, "reader", "GET", `/api/circles/${circleId}/posts?view=saved`, circleId));
    expect(saved.posts.map(({ id }) => id)).toEqual([post.id]);
    expect(await readPost(post.id, "author")).toMatchObject({ saved: false });
    await success(await invoke(saveRoute.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/save`, post.id, { saved: false }));
    await success(await invoke(postReaction.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/reaction`, post.id, { active: false }));
    expect(await readPost(post.id, "reader")).toMatchObject({ saved: false, reaction: { count: 0, active: false } });
  });

  it("supports one-level replies, persisted comment editing, reactions and safe parent deletion", async () => {
    const post = await createPost(await fixture());
    const parent = await createComment(post.id);
    const reply = await createComment(post.id, "author", "That makes the next action much clearer.", parent.id);
    const roots = await success<{ comments: CommentDto[] }>(await invoke(commentsRoute.GET, "author", "GET", `/api/circle-posts/${post.id}/comments?limit=20`, post.id));
    expect(roots.comments.map(({ id }) => id)).toEqual([parent.id]);
    expect(roots.comments[0]?._count.replies).toBe(1);
    const replies = await success<{ comments: CommentDto[] }>(await invoke(commentsRoute.GET, "reader", "GET", `/api/circle-posts/${post.id}/comments?parentId=${parent.id}`, post.id));
    expect(replies.comments.map(({ id }) => id)).toEqual([reply.id]);
    await failure(await invoke(commentsRoute.POST, "reader", "POST", `/api/circle-posts/${post.id}/comments`, post.id, { body: "A nested reply should not silently exceed the supported depth.", parentId: reply.id }), 400);
    await failure(await invoke(commentRoute.PATCH, "author", "PATCH", `/api/circle-comments/${parent.id}`, parent.id, { body: "Someone else's comment cannot be edited." }), 403);
    const edited = await success<{ comment: CommentDto }>(await invoke(commentRoute.PATCH, "reader", "PATCH", `/api/circle-comments/${parent.id}`, parent.id, { body: "Clarify the goal and provide one actionable example." }));
    expect(edited.comment).toMatchObject({ sanitizedBody: "Clarify the goal and provide one actionable example." });
    expect(edited.comment.editedAt).not.toBeNull();
    await success(await invoke(commentReaction.PUT, "author", "PUT", `/api/circle-comments/${parent.id}/reaction`, parent.id, { active: true }));
    await success(await invoke(commentReaction.PUT, "author", "PUT", `/api/circle-comments/${parent.id}/reaction`, parent.id, { active: true }));
    const refreshed = await success<{ comments: CommentDto[] }>(await invoke(commentsRoute.GET, "author", "GET", `/api/circle-posts/${post.id}/comments`, post.id));
    expect(refreshed.comments[0]?.reaction).toEqual({ count: 1, active: true });
    expect(await success(await invoke(commentRoute.DELETE, "reader", "DELETE", `/api/circle-comments/${parent.id}`, parent.id))).toEqual({ deleted: true, id: parent.id });
    expect(await prisma.circleComment.findUnique({ where: { id: parent.id } })).toBeNull();
    expect(await prisma.circleComment.findUnique({ where: { id: reply.id } })).toMatchObject({ parentId: null });
  });

  it("authorizes pinning and locking independently from editing and blocks locked replies", async () => {
    const post = await createPost(await fixture());
    const comment = await createComment(post.id);
    await failure(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${post.id}`, post.id, { isPinned: true }), 403);
    await failure(await invoke(postRoute.PATCH, "reader", "PATCH", `/api/circle-posts/${post.id}`, post.id, { isLocked: true }), 403);
    await success(await invoke(postRoute.PATCH, "moderator", "PATCH", `/api/circle-posts/${post.id}`, post.id, { isPinned: true, isLocked: true }));
    expect(await readPost(post.id, "author")).toMatchObject({ isPinned: true, isLocked: true, viewer: { canComment: false } });
    await failure(await invoke(commentsRoute.POST, "author", "POST", `/api/circle-posts/${post.id}/comments`, post.id, { body: "Posting while locked must not be allowed." }), 403);
    await failure(await invoke(commentsRoute.POST, "owner", "POST", `/api/circle-posts/${post.id}/comments`, post.id, { body: "Owner must unlock before posting too.", parentId: comment.id }), 403);
    await success(await invoke(commentRoute.PATCH, "reader", "PATCH", `/api/circle-comments/${comment.id}`, comment.id, { body: "I can still correct my own existing comment." }));
    await success(await invoke(postRoute.PATCH, "owner", "PATCH", `/api/circle-posts/${post.id}`, post.id, { isPinned: false, isLocked: false }));
    await createComment(post.id, "author", "Discussion can continue after an explicit unlock.");
  });

  it("lets question authors and moderators resolve questions without granting that power to all readers", async () => {
    const circleId = await fixture();
    const question = await createPost(circleId);
    await failure(await invoke(postRoute.PATCH, "reader", "PATCH", `/api/circle-posts/${question.id}`, question.id, { isResolved: true }), 403);
    await success(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${question.id}`, question.id, { isResolved: true }));
    expect(await readPost(question.id)).toMatchObject({ isResolved: true });
    await success(await invoke(postRoute.PATCH, "owner", "PATCH", `/api/circle-posts/${question.id}`, question.id, { isResolved: false }));
    const discussion = await createPost(circleId, "author", { type: "DISCUSSION" });
    await failure(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${discussion.id}`, discussion.id, { isResolved: true }), 400);
  });

  it("paginates posts and applies query/type/mine/open-question filters", async () => {
    const circleId = await fixture();
    const created = [];
    for (let index = 0; index < 5; index++) {
      const post = await createPost(circleId, index === 4 ? "owner" : "author", { title: `Cursor example ${index}`, type: index === 4 ? "UPDATE" : "QUESTION" });
      await prisma.circlePost.update({ where: { id: post.id }, data: { createdAt: new Date(Date.UTC(2026, 8, 1, 0, index)) } });
      created.push(post);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 4; page++) {
      const query = new URLSearchParams({ limit: "2", sort: "oldest" }); if (cursor) query.set("cursor", cursor);
      const data = await success<{ posts: PostDto[]; nextCursor: string | null }>(await invoke(postsRoute.GET, "reader", "GET", `/api/circles/${circleId}/posts?${query}`, circleId));
      seen.push(...data.posts.map(({ id }) => id)); cursor = data.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(created.map(({ id }) => id));
    expect(new Set(seen).size).toBe(seen.length);
    const filtered = await success<{ posts: PostDto[] }>(await invoke(postsRoute.GET, "author", "GET", `/api/circles/${circleId}/posts?q=Cursor+example+2&type=QUESTION&view=mine`, circleId));
    expect(filtered.posts.map(({ id }) => id)).toEqual([created[2]!.id]);
    await createComment(created[0]!.id);
    await success(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${created[3]!.id}`, created[3]!.id, { isResolved: true }));
    const unanswered = await success<{ posts: PostDto[] }>(await invoke(postsRoute.GET, "reader", "GET", `/api/circles/${circleId}/posts?view=unanswered`, circleId));
    // Open questions remain useful after a reply; only explicitly resolved
    // questions (and non-question posts) leave this view.
    expect(unanswered.posts.map(({ id }) => id).sort()).toEqual(created.slice(0, 3).map(({ id }) => id).sort());
    await success(await invoke(postRoute.PATCH, "owner", "PATCH", `/api/circle-posts/${created[0]!.id}`, created[0]!.id, { isPinned: true }));
    const pinned = await success<{ posts: PostDto[] }>(await invoke(postsRoute.GET, "reader", "GET", `/api/circles/${circleId}/posts?limit=2&sort=newest`, circleId));
    expect(pinned.posts[0]?.id).toBe(created[0]!.id);
  });

  it("paginates root comments and replies independently without losing or duplicating records", async () => {
    const post = await createPost(await fixture());
    const roots: CommentDto[] = [];
    for (let index = 0; index < 3; index++) roots.push(await createComment(post.id, "reader", `Root contribution ${index} with a practical idea.`));
    const replies: CommentDto[] = [];
    for (let index = 0; index < 3; index++) replies.push(await createComment(post.id, "author", `Useful response ${index} to this contribution.`, roots[0]!.id));
    for (const [parentId, expected] of [[undefined, roots], [roots[0]!.id, replies]] as const) {
      let cursor: string | null = null;
      const collected: string[] = [];
      for (let page = 0; page < 4; page++) {
        const query = new URLSearchParams({ limit: "1" }); if (parentId) query.set("parentId", parentId); if (cursor) query.set("cursor", cursor);
        const result = await success<{ comments: CommentDto[]; nextCursor: string | null }>(await invoke(commentsRoute.GET, "reader", "GET", `/api/circle-posts/${post.id}/comments?${query}`, post.id));
        collected.push(...result.comments.map(({ id }) => id)); cursor = result.nextCursor; if (!cursor) break;
      }
      expect(collected).toEqual(expected.map(({ id }) => id));
      expect(new Set(collected).size).toBe(expected.length);
    }
  });

  it("denies private reads, replies, reactions, saves and reports to nonmembers", async () => {
    const circleId = await fixture("INVITE_ONLY");
    const post = await createPost(circleId);
    const comment = await createComment(post.id);
    for (const [handler, method, path, id, body] of [
      [postsRoute.GET, "GET", `/api/circles/${circleId}/posts`, circleId, undefined],
      [postRoute.GET, "GET", `/api/circle-posts/${post.id}`, post.id, undefined],
      [commentsRoute.GET, "GET", `/api/circle-posts/${post.id}/comments`, post.id, undefined],
      [commentsRoute.POST, "POST", `/api/circle-posts/${post.id}/comments`, post.id, { body: "Unauthorized private reply.", parentId: comment.id }],
      [postReaction.PUT, "PUT", `/api/circle-posts/${post.id}/reaction`, post.id, { active: true }],
      [commentReaction.PUT, "PUT", `/api/circle-comments/${comment.id}/reaction`, comment.id, { active: true }],
      [saveRoute.PUT, "PUT", `/api/circle-posts/${post.id}/save`, post.id, { saved: true }],
    ] as const) await failure(await invoke(handler, "outsider", method, path, id, body), 404);
    for (const [targetType, targetId] of [["CIRCLE_POST", post.id], ["CIRCLE_COMMENT", comment.id]] as const) await failure(await invoke(reportsRoute.POST, "outsider", "POST", "/api/reports", targetId, { targetType, targetId, reason: "OTHER" }), 404);
  });

  it("does not grant public readers membership permissions or cross-post reply access", async () => {
    const circleId = await fixture();
    const first = await createPost(circleId);
    const second = await createPost(circleId);
    const parent = await createComment(first.id);
    expect(await readPost(first.id, "outsider")).toMatchObject({ viewer: { canComment: false, canEdit: false, canDelete: false } });
    await failure(await invoke(commentsRoute.POST, "outsider", "POST", `/api/circle-posts/${first.id}/comments`, first.id, { body: "A public reader still needs membership before posting." }), 403);
    await failure(await invoke(commentsRoute.POST, "author", "POST", `/api/circle-posts/${second.id}/comments`, second.id, { body: "This reply points at another discussion.", parentId: parent.id }), 404);
    await failure(await invoke(commentsRoute.GET, "author", "GET", `/api/circle-posts/${second.id}/comments?parentId=${parent.id}`, second.id), 404);
  });

  it("enforces sessions, same-origin writes and strict input validation before mutation", async () => {
    const circleId = await fixture();
    const post = await createPost(circleId);
    await failure(await invoke(postRoute.GET, null, "GET", `/api/circle-posts/${post.id}`, post.id), 401);
    // Canonical request admission rejects a foreign Origin before the route's
    // same-origin authorization layer, using the shared BAD_REQUEST contract.
    await failure(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${post.id}`, post.id, { title: "Cross site forged change" }, "https://untrusted.example"), 400, "BAD_REQUEST");
    await failure(await invoke(postReaction.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/reaction`, post.id, { active: true }, "https://untrusted.example"), 400, "BAD_REQUEST");
    await failure(await invoke(saveRoute.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/save`, post.id, { saved: "yes" }), 422);
    await failure(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${post.id}`, post.id, { body: "  " }), 422);
    expect((await readPost(post.id)).title).toBe("A practical engineering question");
    expect((await readPost(post.id)).reaction.count).toBe(0);
  });

  it("moderates created and edited text without publishing held content", async () => {
    const circleId = await fixture();
    const post = await createPost(circleId);
    const comment = await createComment(post.id);
    const unsafe = "password: TEST_ONLY_NOT_A_REAL_CREDENTIAL";
    await failure(await invoke(postsRoute.POST, "author", "POST", `/api/circles/${circleId}/posts`, circleId, { type: "DISCUSSION", body: unsafe }), 422, "CONTENT_HELD");
    await failure(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${post.id}`, post.id, { body: unsafe }), 422, "CONTENT_HELD");
    await failure(await invoke(commentRoute.PATCH, "reader", "PATCH", `/api/circle-comments/${comment.id}`, comment.id, { body: unsafe }), 422, "CONTENT_HELD");
    expect(await prisma.circlePost.findUnique({ where: { id: post.id } })).toMatchObject({ body: post.sanitizedBody });
    expect(await prisma.circleComment.findUnique({ where: { id: comment.id } })).toMatchObject({ body: comment.sanitizedBody });
    expect(await prisma.circlePost.count({ where: { circleId, body: unsafe } })).toBe(0);
  });

  it("creates auditable reports for visible discussions and comments without exposing moderation internals", async () => {
    const post = await createPost(await fixture());
    const comment = await createComment(post.id, "author");
    for (const [targetType, targetId] of [["CIRCLE_POST", post.id], ["CIRCLE_COMMENT", comment.id]] as const) {
      const result = await success<{ report: { id: string; status: string } }>(await invoke(reportsRoute.POST, "reader", "POST", "/api/reports", targetId, { targetType, targetId, reason: "OTHER", details: "Please review this discussion context." }), 201);
      expect(await prisma.report.findUnique({ where: { id: result.report.id } })).toMatchObject({ reporterId: actors.reader.id, reportedUserId: actors.author.id, targetType, targetId });
      expect(await prisma.auditLog.count({ where: { actorId: actors.reader.id, action: "REPORT_CREATED", entityId: result.report.id } })).toBe(1);
      expect(result.report).not.toHaveProperty("details");
    }
  });

  it("rechecks current membership before every interaction after removal", async () => {
    const circleId = await fixture("INVITE_ONLY");
    const post = await createPost(circleId);
    const comment = await createComment(post.id);
    await success(await invoke(saveRoute.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/save`, post.id, { saved: true }));
    await prisma.circleMember.update({ where: { circleId_userId: { circleId, userId: actors.reader.id } }, data: { status: "REMOVED" } });
    await failure(await invoke(postRoute.GET, "reader", "GET", `/api/circle-posts/${post.id}`, post.id), 404);
    await failure(await invoke(postsRoute.GET, "reader", "GET", `/api/circles/${circleId}/posts?view=saved`, circleId), 404);
    await failure(await invoke(commentRoute.PATCH, "reader", "PATCH", `/api/circle-comments/${comment.id}`, comment.id, { body: "A removed member must not continue editing private content." }), 404);
    await failure(await invoke(commentRoute.DELETE, "reader", "DELETE", `/api/circle-comments/${comment.id}`, comment.id), 404);
    await failure(await invoke(postReaction.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/reaction`, post.id, { active: true }), 404);
    expect(await prisma.circleComment.findUnique({ where: { id: comment.id } })).toMatchObject({ body: comment.sanitizedBody });
  });

  it("omits blocked authors from catalog and single-post access instead of leaking their content", async () => {
    const circleId = await fixture();
    const post = await createPost(circleId);
    const block = await prisma.block.create({ data: { blockerId: actors.reader.id, blockedId: actors.author.id } });
    try {
      const list = await success<{ posts: PostDto[] }>(await invoke(postsRoute.GET, "reader", "GET", `/api/circles/${circleId}/posts`, circleId));
      expect(list.posts.some(({ id }) => id === post.id)).toBe(false);
      await failure(await invoke(postRoute.GET, "reader", "GET", `/api/circle-posts/${post.id}`, post.id), 404);
      await failure(await invoke(postReaction.PUT, "reader", "PUT", `/api/circle-posts/${post.id}/reaction`, post.id, { active: true }), 404);
    } finally {
      await prisma.block.delete({ where: { id: block.id } });
    }
    expect((await readPost(post.id)).id).toBe(post.id);
  });

  it("notifies only the discussion and parent-comment authors with private-safe deduplicated previews", async () => {
    const circleId = await fixture("INVITE_ONLY");
    const post = await createPost(circleId);
    const privateBody = "Keep this internal launch observation inside the private discussion.";
    const root = await createComment(post.id, "reader", privateBody);
    const rootNotifications = await prisma.notification.findMany({ where: { metadata: { path: ["commentId"], equals: root.id } } });
    expect(rootNotifications.map(({ userId }) => userId)).toEqual([actors.author.id]);
    const replyBody = "This confidential reply should not be copied into a notification preview.";
    const reply = await createComment(post.id, "moderator", replyBody, root.id);
    const replyNotifications = await prisma.notification.findMany({ where: { metadata: { path: ["commentId"], equals: reply.id } } });
    expect(replyNotifications.map(({ userId }) => userId).sort()).toEqual([actors.author.id, actors.reader.id].sort());
    expect(new Set(replyNotifications.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(2);
    for (const notification of [...rootNotifications, ...replyNotifications]) {
      expect(notification.actionUrl).toBe(`/circles/${circleId}?post=${post.id}`);
      expect(notification.body).not.toContain(privateBody);
      expect(notification.body).not.toContain(replyBody);
      expect(JSON.stringify(notification.metadata)).not.toContain(privateBody);
      expect(JSON.stringify(notification.metadata)).not.toContain(replyBody);
    }
    const authorReply = await createComment(post.id, "author", "Thank you for clarifying the approach.", root.id);
    const authorReplyNotifications = await prisma.notification.findMany({ where: { metadata: { path: ["commentId"], equals: authorReply.id } } });
    expect(authorReplyNotifications.map(({ userId }) => userId)).toEqual([actors.reader.id]);
    const selfComment = await createComment(post.id, "author", "I have clarified the original question.");
    expect(await prisma.notification.count({ where: { metadata: { path: ["commentId"], equals: selfComment.id } } })).toBe(0);
  });

  it("removes stale private discussion notifications from inbox, unread counts and mark-read access", async () => {
    const circleId = await fixture("INVITE_ONLY");
    const post = await createPost(circleId);
    const comment = await createComment(post.id);
    const notice = await prisma.notification.findFirstOrThrow({ where: { userId: actors.author.id, metadata: { path: ["commentId"], equals: comment.id } } });
    const inbox = async () => success<{ notifications: { id: string }[]; unreadCount: number }>(await invoke(notificationsRoute.GET, "author", "GET", "/api/notifications?limit=100", ""));
    const visible = await inbox();
    expect(visible.notifications.some(({ id }) => id === notice.id)).toBe(true);
    const assertHidden = async (onlyThisNotification = true) => {
      const hidden = await inbox();
      expect(hidden.notifications.some(({ id }) => id === notice.id)).toBe(false);
      if (onlyThisNotification) expect(hidden.unreadCount).toBe(visible.unreadCount - 1);
      else expect(hidden.unreadCount).toBeLessThan(visible.unreadCount);
      expect(await success(await invoke(notificationsRoute.PATCH, "author", "PATCH", "/api/notifications", "", { ids: [notice.id] }))).toEqual({ updated: 0 });
    };
    await prisma.circleMember.update({ where: { circleId_userId: { circleId, userId: actors.author.id } }, data: { status: "REMOVED" } });
    await assertHidden();
    await prisma.circleMember.update({ where: { circleId_userId: { circleId, userId: actors.author.id } }, data: { status: "ACTIVE" } });
    expect((await inbox()).notifications.some(({ id }) => id === notice.id)).toBe(true);
    const block = await prisma.block.create({ data: { blockerId: actors.author.id, blockedId: actors.reader.id } });
    try { await assertHidden(false); } finally { await prisma.block.delete({ where: { id: block.id } }); }
    await success(await invoke(commentRoute.DELETE, "reader", "DELETE", `/api/circle-comments/${comment.id}`, comment.id));
    await assertHidden();
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: notice.id } })).readAt).toBeNull();
  });

  it("rechecks reply ancestry and author restrictions without requiring retained outbox events", async () => {
    const circleId = await fixture("INVITE_ONLY");
    const post = await createPost(circleId);
    const root = await createComment(post.id, "reader");
    const reply = await createComment(post.id, "moderator", "This reply stays within the accepted community.", root.id);
    const notice = await prisma.notification.findFirstOrThrow({ where: { userId: actors.author.id, metadata: { path: ["commentId"], equals: reply.id } } });
    const { authorizeEngagementEvents } = await import("@/server/services/event-stream-service");
    const event = await prisma.engagementEvent.findFirstOrThrow({ where: { recipientId: actors.author.id, sourceType: "CIRCLE_COMMENT", sourceId: reply.id } });
    const visibleStream = async () => (await authorizeEngagementEvents(actors.author.id, [event], prisma)).has(event.id);
    const inbox = async () => success<{ notifications: { id: string }[]; unreadCount: number }>(await invoke(notificationsRoute.GET, "author", "GET", "/api/notifications?limit=100", ""));
    expect((await inbox()).notifications.some(({ id }) => id === notice.id)).toBe(true);
    expect(await visibleStream()).toBe(true);
    for (const [subjectType, subjectId] of [["CIRCLE_COMMENT", root.id], ["USER", actors.reader.id], ["USER", actors.owner.id], ["CIRCLE_POST", post.id], ["CIRCLE", circleId]] as const) {
      const removal = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType, subjectId, reason: "Guarded Circle notification visibility regression" } });
      try {
        await prisma.contentRestriction.create({ data: { subjectType, subjectId, removalActionId: removal.id } });
        expect((await inbox()).notifications.some(({ id }) => id === notice.id), subjectType).toBe(false);
        expect(await visibleStream(), subjectType).toBe(false);
      } finally {
        await prisma.contentRestriction.deleteMany({ where: { removalActionId: removal.id } });
        await prisma.moderationAction.delete({ where: { id: removal.id } });
      }
      expect((await inbox()).notifications.some(({ id }) => id === notice.id)).toBe(true);
      expect(await visibleStream()).toBe(true);
    }
    const block = await prisma.block.create({ data: { blockerId: actors.author.id, blockedId: actors.reader.id } });
    try { expect((await inbox()).notifications.some(({ id }) => id === notice.id)).toBe(false); }
    finally { await prisma.block.delete({ where: { id: block.id } }); }
    await prisma.engagementEvent.deleteMany({ where: { recipientId: actors.author.id, sourceType: "CIRCLE_COMMENT", sourceId: reply.id } });
    expect((await inbox()).notifications.some(({ id }) => id === notice.id)).toBe(true);
    await success(await invoke(commentRoute.DELETE, "moderator", "DELETE", `/api/circle-comments/${reply.id}`, reply.id));
    expect((await inbox()).notifications.some(({ id }) => id === notice.id)).toBe(false);
  });

  it("removes exact reported Circle posts and comments through elevated administrator review", async () => {
    const circleId = await fixture("INVITE_ONLY");
    const post = await createPost(circleId);
    const comment = await createComment(post.id, "author");
    const adminReports = await import("@/app/api/admin/reports/[id]/route");
    await withElevatedOwner(async (adminRequest) => {
      for (const [targetType, targetId] of [["CIRCLE_COMMENT", comment.id], ["CIRCLE_POST", post.id]] as const) {
        const { report } = await success<{ report: { id: string } }>(await invoke(reportsRoute.POST, "reader", "POST", "/api/reports", targetId, { targetType, targetId, reason: "OTHER", details: "Please review this specific community contribution." }), 201);
        const result = await success<{ report: { status: string; moderationAction: { id: string } } }>(await adminRequest(adminReports.PATCH, "PATCH", `/api/admin/reports/${report.id}`, report.id, { status: "RESOLVED", action: "REMOVE_CONTENT", reason: "This exact contribution requires removal after human review." }));
        removalActionIds.push(result.report.moderationAction.id);
        expect(result.report.status).toBe("RESOLVED");
        expect(await prisma.contentRestriction.findUnique({ where: { removalActionId: result.report.moderationAction.id } })).toMatchObject({ subjectType: targetType, subjectId: targetId, active: true });
        expect(await prisma.moderationAction.findUnique({ where: { id: result.report.moderationAction.id } })).toMatchObject({ reportId: report.id, actorId: actors.owner.id, targetUserId: actors.author.id, type: "REMOVE_CONTENT", subjectType: targetType, subjectId: targetId });
        if (targetType === "CIRCLE_COMMENT") {
          const comments = await success<{ comments: CommentDto[] }>(await invoke(commentsRoute.GET, "reader", "GET", `/api/circle-posts/${post.id}/comments`, post.id));
          expect(comments.comments.some(({ id }) => id === comment.id)).toBe(false);
          expect(await readPost(post.id)).toMatchObject({ id: post.id, _count: { comments: 0 } });
          await failure(await invoke(commentRoute.PATCH, "author", "PATCH", `/api/circle-comments/${comment.id}`, comment.id, { body: "Removed contributions cannot be edited around moderation." }), 404);
        } else {
          await failure(await invoke(postRoute.GET, "reader", "GET", `/api/circle-posts/${post.id}`, post.id), 404);
          const posts = await success<{ posts: PostDto[] }>(await invoke(postsRoute.GET, "reader", "GET", `/api/circles/${circleId}/posts`, circleId));
          expect(posts.posts.some(({ id }) => id === post.id)).toBe(false);
        }
      }
    });
    expect(await prisma.circlePost.findUnique({ where: { id: post.id } })).not.toBeNull();
    expect(await prisma.circleComment.findUnique({ where: { id: comment.id } })).not.toBeNull();
    expect(await prisma.user.findUnique({ where: { id: actors.owner.id } })).toMatchObject({ role: "USER", passwordHash: null });
  });

  it("claims and removes a held Circle edit through the real elevated review workflow", async () => {
    const post = await createPost(await fixture("INVITE_ONLY"));
    await failure(await invoke(postRoute.PATCH, "author", "PATCH", `/api/circle-posts/${post.id}`, post.id, { body: "password: TEST_ONLY_NOT_A_REAL_CREDENTIAL" }), 422, "CONTENT_HELD");
    const review = await prisma.moderationReview.findFirstOrThrow({ where: { subjectType: "CIRCLE_POST", subjectId: post.id, status: "OPEN" }, include: { check: true } });
    expect(review.check).toMatchObject({ decision: "HOLD", actorId: actors.author.id });
    expect(await readPost(post.id)).toMatchObject({ sanitizedBody: post.sanitizedBody });
    const reviewRoute = await import("@/app/api/admin/moderation/reviews/[id]/route");
    const claimRoute = await import("@/app/api/admin/moderation/reviews/[id]/claim/route");
    await withElevatedOwner(async (adminRequest) => {
      expect(await success(await adminRequest(claimRoute.POST, "POST", `/api/admin/moderation/reviews/${review.id}/claim`, review.id))).toMatchObject({ review: { status: "CLAIMED", claimedByYou: true } });
      const claimed = await success<{ review: { evidence: { purpose: string; content: string }[] } }>(await adminRequest(reviewRoute.GET, "GET", `/api/admin/moderation/reviews/${review.id}`, review.id));
      expect(claimed.review.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ purpose: "QUARANTINE", content: expect.stringContaining("TEST_ONLY_NOT_A_REAL_CREDENTIAL") })]));
      expect(await success(await adminRequest(reviewRoute.PATCH, "PATCH", `/api/admin/moderation/reviews/${review.id}`, review.id, { decision: "REMOVE", reason: "The held edit and source need removal after human safety review." }))).toMatchObject({ review: { status: "RESOLVED", claimedByYou: true } });
      const resolved = await prisma.moderationReview.findUniqueOrThrow({ where: { id: review.id } });
      if (!resolved.resolutionActionId) throw new Error("Review did not record its exact removal action");
      removalActionIds.push(resolved.resolutionActionId);
      expect(await prisma.contentRestriction.findUnique({ where: { removalActionId: resolved.resolutionActionId } })).toMatchObject({ subjectType: "CIRCLE_POST", subjectId: post.id, active: true });
      await failure(await invoke(postRoute.GET, "reader", "GET", `/api/circle-posts/${post.id}`, post.id), 404);
      await failure(await invoke(postRoute.GET, "author", "GET", `/api/circle-posts/${post.id}`, post.id), 404);
      expect(await prisma.circlePost.findUnique({ where: { id: post.id } })).toMatchObject({ sanitizedBody: post.sanitizedBody });
      expect(await prisma.auditLog.count({ where: { actorId: actors.owner.id, action: "MODERATION_REVIEW_REMOVE", entityId: review.id } })).toBe(1);
    });
  });
});
