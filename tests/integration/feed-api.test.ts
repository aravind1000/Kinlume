import { createHash, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SignalComment, SignalComments, SignalFeed, SignalPost, SignalVisibility } from "@/domain/feed";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = Boolean(testDatabaseUrl && process.env.DATABASE_URL === testDatabaseUrl
  && new URL(testDatabaseUrl).pathname === "/nexus_test"
  && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(testDatabaseUrl).hostname));
if (testDatabaseUrl && !guarded) throw new Error("Signals API tests require the exact opted-in loopback nexus_test database.");

type Actor = "author" | "reader" | "outsider";
type Handler = (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>;

describe.skipIf(!guarded)("Signals API persistence, useful connections and privacy", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let feed: typeof import("@/app/api/feed/route");
  let posts: typeof import("@/app/api/posts/route");
  let post: typeof import("@/app/api/posts/[id]/route");
  let reactions: typeof import("@/app/api/posts/[id]/reaction/route");
  let saves: typeof import("@/app/api/posts/[id]/save/route");
  let reposts: typeof import("@/app/api/posts/[id]/repost/route");
  let comments: typeof import("@/app/api/posts/[id]/comments/route");
  let comment: typeof import("@/app/api/post-comments/[id]/route");
  let commentReactions: typeof import("@/app/api/post-comments/[id]/reaction/route");
  let reports: typeof import("@/app/api/reports/route");
  const marker = `signals-api-${randomUUID()}`;
  const userIds: string[] = [];
  const actors = {} as Record<Actor, { id: string; token: string }>;
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;

  async function invoke(handler: Handler, actor: Actor | null, method: string, path: string, id = "", body?: unknown, requestOrigin = origin) {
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
  async function createPost(overrides: { body?: string; kind?: SignalPost["kind"]; visibility?: SignalVisibility; topics?: string[]; linkUrl?: string } = {}, actor: Actor = "author") {
    return (await success<{ post: SignalPost }>(await invoke(posts.POST, actor, "POST", "/api/posts", "", {
      kind: "QUESTION", visibility: "PUBLIC", topics: ["Engineering"],
      body: `How can a first-time builder improve architecture reviews? ${marker} ${randomUUID()}`, ...overrides,
    }), 201)).post;
  }
  async function readPost(id: string, actor: Actor = "reader") {
    return (await success<{ post: SignalPost }>(await invoke(post.GET, actor, "GET", `/api/posts/${id}`, id))).post;
  }
  async function readFeed(actor: Actor = "reader", query: Record<string, string> = {}) {
    return success<SignalFeed>(await invoke(feed.GET, actor, "GET", `/api/feed?${new URLSearchParams({ q: marker, limit: "30", ...query })}`));
  }
  async function createComment(postId: string, actor: Actor = "reader", parentId?: string) {
    return (await success<{ comment: SignalComment }>(await invoke(comments.POST, actor, "POST", `/api/posts/${postId}/comments`, postId, {
      body: "Start with the user goal and one small, actionable design decision.", ...(parentId ? { parentId } : {}),
    }), 201)).comment;
  }
  async function connect(first: Actor = "author", second: Actor = "reader") {
    const [userAId, userBId] = [actors[first].id, actors[second].id].sort() as [string, string];
    return prisma.connection.upsert({ where: { userAId_userBId: { userAId, userBId } },
      create: { userAId, userBId, relationshipType: "COLLABORATION", status: "ACTIVE" },
      update: { status: "ACTIVE", endedAt: null },
    });
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    feed = await import("@/app/api/feed/route");
    posts = await import("@/app/api/posts/route");
    post = await import("@/app/api/posts/[id]/route");
    reactions = await import("@/app/api/posts/[id]/reaction/route");
    saves = await import("@/app/api/posts/[id]/save/route");
    reposts = await import("@/app/api/posts/[id]/repost/route");
    comments = await import("@/app/api/posts/[id]/comments/route");
    comment = await import("@/app/api/post-comments/[id]/route");
    commentReactions = await import("@/app/api/post-comments/[id]/reaction/route");
    reports = await import("@/app/api/reports/route");
    const sessions = await import("@/lib/auth/session");
    const documents = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(documents).toHaveLength(2);
    const now = new Date();
    for (const actor of ["author", "reader", "outsider"] as const) {
      const user = await prisma.user.create({ data: {
        email: `${marker}-${actor}@nexus.test`, referralCode: `${marker}-${actor}`,
        emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
        profile: { create: { firstName: actor, lastName: "Signals fixture", ageRange: "AGE_25_34", headline: "Building useful collaborative tools" } },
        preference: { create: { defaultProfileVisibility: "PUBLIC" } },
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
    // Only suite-owned actors are removed; Post self/FK cascades dispose their
    // originals, reposts and interactions without touching retained demo data.
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 30_000);

  it("persists a useful signal and only lets its author edit or delete it", async () => {
    const created = await createPost({ kind: "BUILDING", linkUrl: "https://example.org/project" });
    expect(await readPost(created.id)).toMatchObject({ kind: "BUILDING", linkUrl: "https://example.org/project", viewer: { canEdit: false, canDelete: false } });
    expect(await readPost(created.id, "author")).toMatchObject({ viewer: { canEdit: true, canDelete: true } });
    await failure(await invoke(post.PATCH, "reader", "PATCH", `/api/posts/${created.id}`, created.id, { body: "Someone else's words must not be overwritten." }), 403);
    await failure(await invoke(post.DELETE, "reader", "DELETE", `/api/posts/${created.id}`, created.id), 403);
    const edited = await success<{ post: SignalPost }>(await invoke(post.PATCH, "author", "PATCH", `/api/posts/${created.id}`, created.id, { body: `A practical updated architecture milestone. ${marker}` }));
    expect(edited.post.editedAt).not.toBeNull();
    expect((await prisma.post.findUniqueOrThrow({ where: { id: created.id } })).sanitizedBody).toBe(edited.post.sanitizedBody);
    const contribution = await createComment(created.id);
    await success(await invoke(reactions.PUT, "reader", "PUT", `/api/posts/${created.id}/reaction`, created.id));
    await success(await invoke(saves.PUT, "reader", "PUT", `/api/posts/${created.id}/save`, created.id));
    await success(await invoke(commentReactions.PUT, "author", "PUT", `/api/post-comments/${contribution.id}/reaction`, contribution.id));
    await success(await invoke(post.DELETE, "author", "DELETE", `/api/posts/${created.id}`, created.id));
    expect(await prisma.post.findUnique({ where: { id: created.id } })).toBeNull();
    expect(await prisma.postComment.count({ where: { postId: created.id } })).toBe(0);
    expect(await prisma.postReaction.count({ where: { postId: created.id } })).toBe(0);
    expect(await prisma.postSave.count({ where: { postId: created.id } })).toBe(0);
    expect(await prisma.postCommentReaction.count({ where: { commentId: contribution.id } })).toBe(0);
    await failure(await invoke(post.GET, "reader", "GET", `/api/posts/${created.id}`, created.id), 404);
  });

  it("projects profile field privacy separately from a publicly shared signal", async () => {
    const created = await createPost();
    await prisma.userPreference.update({ where: { userId: actors.author.id }, data: { defaultProfileVisibility: "PRIVATE" } });
    try {
      const visible = await readPost(created.id);
      expect(visible.sanitizedBody).toBe(created.sanitizedBody);
      expect(visible.author.profile).toMatchObject({ firstName: null, lastName: null, headline: null, avatarUrl: null });
      expect(visible.viewer.canHelp).toBe(false);
      expect(JSON.stringify(visible)).not.toMatch(/passwordHash|emailVerifiedAt|moderation|reputationSignals/);
    } finally {
      await prisma.userPreference.update({ where: { userId: actors.author.id }, data: { defaultProfileVisibility: "PUBLIC" } });
    }
  });

  it("respects discovery opt-out when offering help without hiding deliberately public content", async () => {
    const created = await createPost({ kind: "OFFER" });
    expect((await readPost(created.id)).viewer.canHelp).toBe(true);
    await prisma.user.update({ where: { id: actors.author.id }, data: { discoverable: false, discoveryMode: "OPTED_OUT" } });
    try {
      expect(await readPost(created.id)).toMatchObject({ sanitizedBody: created.sanitizedBody, viewer: { canHelp: false } });
    } finally {
      await prisma.user.update({ where: { id: actors.author.id }, data: { discoverable: true, discoveryMode: "VISIBLE" } });
    }
  });

  it("persists idempotent likes and private saves, including concurrent retries", async () => {
    const created = await createPost();
    for (const response of await Promise.all([1, 2].map(() => invoke(reactions.PUT, "reader", "PUT", `/api/posts/${created.id}/reaction`, created.id)))) {
      expect((await success<{ post: SignalPost }>(response)).post.reaction).toEqual({ count: 1, active: true });
    }
    expect(await prisma.postReaction.count({ where: { postId: created.id, userId: actors.reader.id } })).toBe(1);
    for (let attempt = 0; attempt < 2; attempt++) await success(await invoke(saves.PUT, "reader", "PUT", `/api/posts/${created.id}/save`, created.id));
    expect((await readFeed("reader", { view: "saved" })).posts.map(({ id }) => id)).toContain(created.id);
    expect((await readFeed("author", { view: "saved" })).posts.map(({ id }) => id)).not.toContain(created.id);
    expect(await readPost(created.id, "author")).toMatchObject({ saved: false, reaction: { count: 1, active: false } });
    for (let attempt = 0; attempt < 2; attempt++) {
      await success(await invoke(reactions.DELETE, "reader", "DELETE", `/api/posts/${created.id}/reaction`, created.id));
      await success(await invoke(saves.DELETE, "reader", "DELETE", `/api/posts/${created.id}/save`, created.id));
    }
    expect(await readPost(created.id)).toMatchObject({ saved: false, reaction: { count: 0, active: false } });
  });

  it("supports threaded comments, own edits, likes, and rejects cross-post or deeper replies", async () => {
    const first = await createPost();
    const second = await createPost();
    const parent = await createComment(first.id);
    const reply = await createComment(first.id, "author", parent.id);
    const roots = await success<SignalComments>(await invoke(comments.GET, "reader", "GET", `/api/posts/${first.id}/comments`, first.id));
    expect(roots.comments.map(({ id }) => id)).toEqual([parent.id]);
    expect(roots.comments[0]?._count.replies).toBe(1);
    const thread = await success<SignalComments>(await invoke(comments.GET, "reader", "GET", `/api/posts/${first.id}/comments?parentId=${parent.id}`, first.id));
    expect(thread.comments.map(({ id }) => id)).toEqual([reply.id]);
    await failure(await invoke(comments.POST, "reader", "POST", `/api/posts/${second.id}/comments`, second.id, { body: "Cross-post reply must not be accepted.", parentId: parent.id }), 404);
    await failure(await invoke(comments.POST, "reader", "POST", `/api/posts/${first.id}/comments`, first.id, { body: "A deeper nested reply must be rejected.", parentId: reply.id }), 400);
    await failure(await invoke(comment.PATCH, "author", "PATCH", `/api/post-comments/${parent.id}`, parent.id, { body: "Cannot rewrite someone else's contribution." }), 403);
    await success(await invoke(comment.PATCH, "reader", "PATCH", `/api/post-comments/${parent.id}`, parent.id, { body: "Clarify the goal and propose one measurable next step." }));
    expect(await prisma.postComment.findUnique({ where: { id: parent.id } })).toMatchObject({ sanitizedBody: "Clarify the goal and propose one measurable next step.", editedAt: expect.any(Date) });
    for (let attempt = 0; attempt < 2; attempt++) await success(await invoke(commentReactions.PUT, "author", "PUT", `/api/post-comments/${parent.id}/reaction`, parent.id));
    expect(await prisma.postCommentReaction.count({ where: { commentId: parent.id, userId: actors.author.id } })).toBe(1);
    await success(await invoke(commentReactions.DELETE, "author", "DELETE", `/api/post-comments/${parent.id}/reaction`, parent.id));
    await success(await invoke(comment.DELETE, "reader", "DELETE", `/api/post-comments/${parent.id}`, parent.id));
    expect(await prisma.postComment.findUnique({ where: { id: parent.id } })).toBeNull();
    expect(await prisma.postComment.findUnique({ where: { id: reply.id } })).toBeNull();
  });

  it("enforces comment locks and resolves help requests without allowing another reader to change them", async () => {
    const created = await createPost({ kind: "LOOKING_FOR" });
    await failure(await invoke(post.PATCH, "reader", "PATCH", `/api/posts/${created.id}`, created.id, { commentsLocked: true, isResolved: true }), 403);
    await success(await invoke(post.PATCH, "author", "PATCH", `/api/posts/${created.id}`, created.id, { commentsLocked: true }));
    expect(await readPost(created.id)).toMatchObject({ commentsLocked: true, viewer: { canComment: false } });
    await failure(await invoke(comments.POST, "reader", "POST", `/api/posts/${created.id}/comments`, created.id, { body: "A locked discussion must not accept replies." }), 403);
    await success(await invoke(post.PATCH, "author", "PATCH", `/api/posts/${created.id}`, created.id, { commentsLocked: false, isResolved: true }));
    expect((await readFeed("reader", { view: "help" })).posts.map(({ id }) => id)).not.toContain(created.id);
    await createComment(created.id);
  });

  it("paginates comment threads without duplicates and hides replies to a restricted parent", async () => {
    const created = await createPost();
    const roots: SignalComment[] = [];
    for (let index = 0; index < 3; index++) roots.push(await createComment(created.id));
    const replies: SignalComment[] = [];
    for (let index = 0; index < 3; index++) replies.push(await createComment(created.id, "outsider", roots[0]!.id));
    for (const [parentId, expected] of [[undefined, roots], [roots[0]!.id, replies]] as const) {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 4; page++) {
        const query = new URLSearchParams({ limit: "1", ...(parentId ? { parentId } : {}), ...(cursor ? { cursor } : {}) });
        const result: SignalComments = await success<SignalComments>(await invoke(comments.GET, "author", "GET", `/api/posts/${created.id}/comments?${query}`, created.id));
        seen.push(...result.comments.map(({ id }) => id)); cursor = result.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual(expected.map(({ id }) => id));
      expect(new Set(seen).size).toBe(expected.length);
    }
    const action = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType: "POST_COMMENT", subjectId: roots[0]!.id, reason: "Guarded Signals thread restriction regression" } });
    try {
      await prisma.contentRestriction.create({ data: { subjectType: "POST_COMMENT", subjectId: roots[0]!.id, removalActionId: action.id } });
      const visible = await success<SignalComments>(await invoke(comments.GET, "author", "GET", `/api/posts/${created.id}/comments`, created.id));
      expect(visible.comments.map(({ id }) => id)).toEqual(roots.slice(1).map(({ id }) => id));
      expect((await readPost(created.id))._count.comments).toBe(2);
      await failure(await invoke(comments.GET, "outsider", "GET", `/api/posts/${created.id}/comments?parentId=${roots[0]!.id}`, created.id), 404);
      await failure(await invoke(comment.PATCH, "outsider", "PATCH", `/api/post-comments/${replies[0]!.id}`, replies[0]!.id, { body: "A hidden ancestor cannot be bypassed by editing a reply." }), 404);
    } finally {
      await prisma.contentRestriction.deleteMany({ where: { removalActionId: action.id } });
      await prisma.moderationAction.delete({ where: { id: action.id } });
    }
  });

  it("never grants strangers access to private or connections-only signals or their interaction endpoints", async () => {
    const connection = await connect();
    try {
      const privatePost = await createPost({ visibility: "PRIVATE" });
      const connectedPost = await createPost({ visibility: "CONNECTIONS_ONLY" });
      const privateComment = await createComment(privatePost.id, "author");
      expect((await readPost(connectedPost.id)).id).toBe(connectedPost.id);
      expect((await readFeed("reader", { view: "connections" })).posts.map(({ id }) => id)).toContain(connectedPost.id);
      await success(await invoke(reports.POST, "reader", "POST", "/api/reports", "", { targetType: "POST", targetId: connectedPost.id, reason: "OTHER" }), 201);
      for (const [id, actor] of [[privatePost.id, "reader"], [connectedPost.id, "outsider"]] as const) {
        for (const [handler, method, suffix, body] of [
          [post.GET, "GET", "", undefined], [reactions.PUT, "PUT", "/reaction", undefined],
          [saves.PUT, "PUT", "/save", undefined], [reposts.POST, "POST", "/repost", undefined],
          [comments.GET, "GET", "/comments", undefined], [comments.POST, "POST", "/comments", { body: "A private contribution must not be accepted." }],
        ] as const) await failure(await invoke(handler, actor, method, `/api/posts/${id}${suffix}`, id, body), 404);
        await failure(await invoke(reports.POST, actor, "POST", "/api/reports", "", { targetType: "POST", targetId: id, reason: "OTHER" }), 404);
        expect((await readFeed(actor)).posts.map((row) => row.id)).not.toContain(id);
      }
      await failure(await invoke(commentReactions.PUT, "reader", "PUT", `/api/post-comments/${privateComment.id}/reaction`, privateComment.id), 404);
    } finally { await prisma.connection.delete({ where: { id: connection.id } }); }
  });

  it("rechecks connection consent for saved signals immediately after disconnect", async () => {
    const connection = await connect();
    const created = await createPost({ visibility: "CONNECTIONS_ONLY" });
    await success(await invoke(saves.PUT, "reader", "PUT", `/api/posts/${created.id}/save`, created.id));
    const removal = await import("@/app/api/connections/[id]/remove/route");
    await success(await invoke(removal.POST, "reader", "POST", `/api/connections/${connection.id}/remove`, connection.id, { connectedAt: connection.connectedAt.toISOString() }));
    expect((await readFeed("reader", { view: "saved" })).posts.map(({ id }) => id)).not.toContain(created.id);
    await failure(await invoke(post.GET, "reader", "GET", `/api/posts/${created.id}`, created.id), 404);
    await failure(await invoke(reactions.PUT, "reader", "PUT", `/api/posts/${created.id}/reaction`, created.id), 404);
  });

  it("stores one repost per actor and rechecks original visibility instead of copying private text", async () => {
    const original = await createPost();
    const checksBefore = await prisma.moderationCheck.findMany({ where: { actorId: actors.reader.id, subjectType: "POST" }, select: { id: true } });
    const concurrent = await Promise.all([1, 2].map(() => invoke(reposts.POST, "reader", "POST", `/api/posts/${original.id}/repost`, original.id)));
    const first = (await success<{ post: SignalPost }>(concurrent[0]!, 201)).post;
    expect((await success<{ post: SignalPost }>(concurrent[1]!, 201)).post.id).toBe(first.id);
    const newChecks = await prisma.moderationCheck.findMany({ where: { actorId: actors.reader.id, subjectType: "POST", id: { notIn: checksBefore.map(({ id }) => id) } }, select: { subjectId: true } });
    expect(newChecks).toEqual([{ subjectId: first.id }]);
    const secondResponse = await invoke(reposts.POST, "reader", "POST", `/api/posts/${original.id}/repost`, original.id);
    expect([200, 201]).toContain(secondResponse.status);
    const second = (await success<{ post: SignalPost }>(secondResponse, secondResponse.status)).post;
    expect(second.id).toBe(first.id);
    expect(await prisma.post.count({ where: { authorId: actors.reader.id, repostOfId: original.id } })).toBe(1);
    expect((await readPost(first.id, "outsider")).original?.id).toBe(original.id);
    await success(await invoke(post.PATCH, "author", "PATCH", `/api/posts/${original.id}`, original.id, { visibility: "PRIVATE" }));
    await failure(await invoke(post.GET, "outsider", "GET", `/api/posts/${first.id}`, first.id), 404);
    const hidden = await readFeed("outsider");
    expect(hidden.posts.map(({ id }) => id)).not.toContain(first.id);
    expect(JSON.stringify(hidden)).not.toContain(original.sanitizedBody);
    await success(await invoke(post.DELETE, "author", "DELETE", `/api/posts/${original.id}`, original.id));
    expect(await prisma.post.findUnique({ where: { id: first.id } })).toBeNull();
  });

  it("excludes blocked authors and their comments and reaction counts in both block directions", async () => {
    const created = await createPost();
    const contribution = await createComment(created.id);
    await success(await invoke(reactions.PUT, "reader", "PUT", `/api/posts/${created.id}/reaction`, created.id));
    for (const [blockerId, blockedId] of [[actors.author.id, actors.reader.id], [actors.reader.id, actors.author.id]]) {
      const block = await prisma.block.create({ data: { blockerId: blockerId!, blockedId: blockedId! } });
      try {
        await failure(await invoke(post.GET, "reader", "GET", `/api/posts/${created.id}`, created.id), 404);
        expect((await readFeed("reader")).posts.map(({ id }) => id)).not.toContain(created.id);
        const own = await readPost(created.id, "author");
        expect(own.reaction.count).toBe(0);
        const visibleComments = await success<SignalComments>(await invoke(comments.GET, "author", "GET", `/api/posts/${created.id}/comments`, created.id));
        expect(visibleComments.comments.map(({ id }) => id)).not.toContain(contribution.id);
      } finally { await prisma.block.delete({ where: { id: block.id } }); }
    }
  });

  it("omits moderated content and inactive authors from direct reads, feeds and interactions", async () => {
    const created = await createPost();
    for (const [subjectType, subjectId] of [["POST", created.id], ["USER", actors.author.id]] as const) {
      const action = await prisma.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType, subjectId, reason: "Guarded Signals projection regression" } });
      try {
        await prisma.contentRestriction.create({ data: { subjectType, subjectId, removalActionId: action.id } });
        await failure(await invoke(post.GET, "reader", "GET", `/api/posts/${created.id}`, created.id), 404);
        await failure(await invoke(reactions.PUT, "reader", "PUT", `/api/posts/${created.id}/reaction`, created.id), 404);
        expect((await readFeed()).posts.map(({ id }) => id)).not.toContain(created.id);
      } finally {
        await prisma.contentRestriction.deleteMany({ where: { removalActionId: action.id } });
        await prisma.moderationAction.delete({ where: { id: action.id } });
      }
    }
    await prisma.user.update({ where: { id: actors.author.id }, data: { status: "SUSPENDED" } });
    try { await failure(await invoke(post.GET, "reader", "GET", `/api/posts/${created.id}`, created.id), 404); }
    finally { await prisma.user.update({ where: { id: actors.author.id }, data: { status: "ACTIVE" } }); }
  });

  it("holds unsafe creation and edits before publishing and retains the last approved text", async () => {
    const created = await createPost();
    const contribution = await createComment(created.id);
    const unsafe = "password: TEST_ONLY_NOT_A_REAL_CREDENTIAL";
    await failure(await invoke(posts.POST, "author", "POST", "/api/posts", "", { body: unsafe, kind: "UPDATE", visibility: "PUBLIC" }), 422, "CONTENT_HELD");
    await failure(await invoke(post.PATCH, "author", "PATCH", `/api/posts/${created.id}`, created.id, { body: unsafe }), 422, "CONTENT_HELD");
    await failure(await invoke(comment.PATCH, "reader", "PATCH", `/api/post-comments/${contribution.id}`, contribution.id, { body: unsafe }), 422, "CONTENT_HELD");
    expect((await readPost(created.id)).sanitizedBody).toBe(created.sanitizedBody);
    expect(await prisma.postComment.findUnique({ where: { id: contribution.id } })).toMatchObject({ sanitizedBody: contribution.sanitizedBody });
    expect(await prisma.post.count({ where: { authorId: actors.author.id, body: unsafe } })).toBe(0);
  });

  it("creates scoped reports for visible signals and comments without publishing report details", async () => {
    const created = await createPost();
    const contribution = await createComment(created.id, "author");
    for (const [targetType, targetId] of [["POST", created.id], ["POST_COMMENT", contribution.id]] as const) {
      const result = await success<{ report: { id: string } }>(await invoke(reports.POST, "reader", "POST", "/api/reports", "", { targetType, targetId, reason: "OTHER", details: "Please review this precise contribution." }), 201);
      expect(await prisma.report.findUnique({ where: { id: result.report.id } })).toMatchObject({ reporterId: actors.reader.id, reportedUserId: actors.author.id, targetType, targetId });
      expect(await prisma.auditLog.count({ where: { action: "REPORT_CREATED", entityId: result.report.id } })).toBe(1);
      expect(result.report).not.toHaveProperty("details");
    }
  });

  it("uses deterministic keyset pagination and applies kind, text and own-post filters", async () => {
    const unique = `cursor-${randomUUID()}`;
    const created: SignalPost[] = [];
    for (let index = 0; index < 4; index++) created.push(await createPost({ body: `${marker} ${unique} useful milestone ${index}`, kind: index === 3 ? "MILESTONE" : "BUILDING" }));
    await prisma.post.updateMany({ where: { id: { in: created.map(({ id }) => id) } }, data: { createdAt: new Date("2026-10-03T09:00:00.000Z") } });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const result: SignalFeed = await readFeed("reader", { q: unique, limit: "2", ...(cursor ? { cursor } : {}) });
      seen.push(...result.posts.map(({ id }) => id)); cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(new Set(seen).size).toBe(4);
    expect(seen).toHaveLength(4);
    expect(seen.sort()).toEqual(created.map(({ id }) => id).sort());
    expect((await readFeed("author", { q: unique, kind: "MILESTONE", view: "mine" })).posts.map(({ id }) => id)).toEqual([created[3]!.id]);
    expect((await readFeed("reader", { q: unique, view: "mine" })).posts).toEqual([]);
    await failure(await invoke(feed.GET, "reader", "GET", "/api/feed?cursor=not-a-valid-cursor"), 400);
  });

  it("turns a help signal into a consent-based connection request, not an unrestricted conversation", async () => {
    const created = await createPost({ kind: "LOOKING_FOR" }, "outsider");
    expect(await readPost(created.id)).toMatchObject({ viewer: { canHelp: true, connectionStatus: "NONE" } });
    const connections = await import("@/app/api/connections/route");
    const request = (await success<{ request: { id: string } }>(await invoke(connections.POST, "reader", "POST", "/api/connections", "", {
      receiverId: actors.outsider.id, relationshipType: "COLLABORATION",
      reason: "I can help review the architecture described in your Signals post.",
      commonGround: "We are both working on practical engineering collaboration.",
    }), 201)).request;
    expect(await prisma.connectionRequest.findUnique({ where: { id: request.id } })).toMatchObject({ senderId: actors.reader.id, receiverId: actors.outsider.id, status: "PENDING" });
    expect(await readPost(created.id)).toMatchObject({ viewer: { connectionStatus: "PENDING_SENT" } });
    expect(await prisma.conversation.count({ where: { AND: [{ participants: { some: { userId: actors.reader.id } } }, { participants: { some: { userId: actors.outsider.id } } }] } })).toBe(0);
    const acceptance = await import("@/app/api/connections/requests/[id]/accept/route");
    await success(await invoke(acceptance.POST, "outsider", "POST", `/api/connections/requests/${request.id}/accept`, request.id));
    expect(await readPost(created.id)).toMatchObject({ viewer: { connectionStatus: "CONNECTED" } });
    expect(await prisma.conversation.count({ where: { AND: [{ participants: { some: { userId: actors.reader.id } } }, { participants: { some: { userId: actors.outsider.id } } }] } })).toBe(1);
  });

  it("enforces authentication, canonical-origin writes and strict validation before mutation", async () => {
    await failure(await invoke(feed.GET, null, "GET", "/api/feed"), 401);
    await failure(await invoke(posts.POST, null, "POST", "/api/posts", "", { body: "Anonymous authors cannot publish." }), 401);
    await failure(await invoke(posts.POST, "author", "POST", "/api/posts", "", { body: "Cross-site content must never be created." }, "https://untrusted.example"), 400, "BAD_REQUEST");
    for (const body of [{ body: "   " }, { body: "Valid content", visibility: "MATCHING_ONLY" }, { body: "Valid content", linkUrl: "javascript:alert(1)" }, { body: "Valid content", authorId: actors.outsider.id }]) {
      await failure(await invoke(posts.POST, "author", "POST", "/api/posts", "", body), 422);
    }
    expect(await prisma.post.count({ where: { authorId: actors.author.id, body: "Cross-site content must never be created." } })).toBe(0);
  });

  it("enforces the persistent publishing limit with a retry hint and no extra post", async () => {
    expect(process.env.RATE_LIMIT_PROVIDER).toBe("database");
    const key = createHash("sha256").update(`signal-create:${actors.outsider.id}`).digest("hex");
    const prior = await prisma.rateLimitBucket.findUnique({ where: { key } });
    const countBefore = await prisma.post.count({ where: { authorId: actors.outsider.id } });
    try {
      await prisma.rateLimitBucket.upsert({ where: { key },
        create: { key, count: 30, resetAt: new Date(Date.now() + 60_000) },
        update: { count: 30, resetAt: new Date(Date.now() + 60_000) },
      });
      const response = await invoke(posts.POST, "outsider", "POST", "/api/posts", "", { body: "This over-limit signal must not be published.", kind: "UPDATE" });
      expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
      await failure(response, 429, "RATE_LIMITED");
      expect(await prisma.post.count({ where: { authorId: actors.outsider.id } })).toBe(countBefore);
    } finally {
      if (prior) await prisma.rateLimitBucket.update({ where: { key }, data: { count: prior.count, resetAt: prior.resetAt } });
      else await prisma.rateLimitBucket.deleteMany({ where: { key } });
    }
  });
});
