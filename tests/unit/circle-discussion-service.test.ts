import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {
    $transaction: vi.fn(), user: { findFirst: vi.fn() }, circle: { findFirst: vi.fn() },
    contentRestriction: { findFirst: vi.fn(), findMany: vi.fn() },
    circlePost: { findFirst: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    circleComment: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    circleMember: { findMany: vi.fn() }, auditLog: { create: vi.fn() },
    circlePostReaction: { upsert: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    circleCommentReaction: { upsert: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    circlePostSave: { upsert: vi.fn(), deleteMany: vi.fn() },
  },
  moderated: vi.fn(), evaluate: vi.fn(), activity: vi.fn(), notification: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: mocks.db }));
vi.mock("@/server/services/moderated-mutation-service", () => ({ executeModeratedMutation: mocks.moderated }));
vi.mock("@/server/services/moderation-policy", () => ({ evaluateContent: mocks.evaluate }));
vi.mock("@/server/services/engagement-outbox", () => ({ appendEngagementEvents: mocks.activity, createNotificationWithEvent: mocks.notification }));
import { createDiscussionComment, createDiscussionPost, deleteDiscussionComment, getDiscussionPost, listDiscussionComments, listDiscussionPosts, setDiscussionReaction, setDiscussionSaved, updateDiscussionComment, updateDiscussionPost } from "@/server/services/circle-discussion-service";
import { circleDiscussionQuerySchema, circleDiscussionCommentQuerySchema, circleDiscussionUpdateSchema, circleDiscussionCommentSchema, circleDiscussionReactionSchema, circleDiscussionSaveSchema } from "@/lib/validation/community";

const date = new Date("2026-09-30T12:00:00.000Z");
const author = { id: "author", profile: { id: "profile", firstName: "Private", lastName: "Name", headline: "Private role", avatarUrl: "/private-photo", avatarStorageObjectId: null }, preference: { defaultProfileVisibility: "PRIVATE" }, profilePrivacy: [] };
const post = { id: "post", circleId: "circle", authorId: "author", type: "QUESTION", title: "A useful question", body: "raw should not be returned", sanitizedBody: "How can we improve accessible onboarding?", metadata: { secret: true }, isPinned: false, isLocked: false, isResolved: false, editedAt: null, createdAt: date, updatedAt: date, author, reactions: [], saves: [], _count: { comments: 1, reactions: 2 } };
const comment = { id: "comment", postId: "post", authorId: "author", parentId: null, body: "raw", sanitizedBody: "Start with an accessibility review.", editedAt: null, createdAt: date, updatedAt: date, author, reactions: [], _count: { replies: 0, reactions: 0 } };
type MockDb = typeof mocks.db;
type Moderated = { evaluate: () => Promise<unknown>; authorize: (db: MockDb) => Promise<unknown>; publish: (db: MockDb) => Promise<unknown> };

describe("Circle discussion authorization and projection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.db.$transaction.mockImplementation((work: (db: MockDb) => Promise<unknown>) => work(mocks.db));
    mocks.moderated.mockImplementation(async (input: Moderated) => { await input.evaluate(); await input.authorize(mocks.db); return input.publish(mocks.db); });
    mocks.evaluate.mockResolvedValue({ decision: "ALLOW" });
    mocks.db.user.findFirst.mockResolvedValue({ id: "author" });
    mocks.db.circle.findFirst.mockResolvedValue({ id: "circle", creatorId: "owner", visibility: "PUBLIC", members: [{ status: "ACTIVE", role: "MEMBER" }] });
    mocks.db.circlePost.findFirst.mockResolvedValue(post);
    mocks.db.circlePost.findUniqueOrThrow.mockResolvedValue(post);
    mocks.db.circlePost.findMany.mockResolvedValue([post]);
    mocks.db.circleComment.findFirst.mockResolvedValue(comment);
    mocks.db.circleComment.findUniqueOrThrow.mockResolvedValue(comment);
    mocks.db.circleComment.findUnique.mockResolvedValue(comment);
    mocks.db.circleComment.findMany.mockResolvedValue([comment]);
    mocks.db.circleMember.findMany.mockResolvedValue([]);
    mocks.db.contentRestriction.findFirst.mockResolvedValue(null);
    mocks.db.contentRestriction.findMany.mockResolvedValue([]);
    mocks.db.circlePostReaction.count.mockResolvedValue(1);
    mocks.db.circleCommentReaction.count.mockResolvedValue(1);
  });

  it("projects private identity, omits raw content and metadata, and exposes only actual permissions", async () => {
    mocks.db.circle.findFirst.mockResolvedValue({ id: "circle", creatorId: "owner", visibility: "PUBLIC", members: [] });
    const result = await getDiscussionPost("reader", "post");
    expect(result).not.toHaveProperty("body"); expect(result).not.toHaveProperty("metadata");
    expect(result.author).toEqual({ id: "author", profile: { firstName: null, lastName: null, headline: null, avatarUrl: null } });
    expect(result.viewer).toEqual({ canEdit: false, canDelete: false, canModerate: false, canComment: false, canReact: false, canSave: false, canResolve: false, canReport: true });
    expect(result.reaction).toEqual({ count: 2, active: false }); expect(result.saved).toBe(false);
  });

  it("allows authors to edit through moderation and records an audit without storing draft text there", async () => {
    await updateDiscussionPost("author", "post", { body: "A safer and more specific onboarding question." });
    expect(mocks.evaluate).toHaveBeenCalledWith(expect.objectContaining({ surface: "CIRCLE_POST", sourceId: "post" }));
    expect(mocks.db.circlePost.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sanitizedBody: "A safer and more specific onboarding question.", editedAt: expect.any(Date) }) }));
    expect(mocks.db.auditLog.create).toHaveBeenCalledWith({ data: { actorId: "author", action: "CIRCLE_POST_EDITED", entityType: "CirclePost", entityId: "post", metadata: { circleId: "circle" } } });
    expect(mocks.db.circle.findFirst.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("rejects someone else's content edit before evaluating it, including a moderator", async () => {
    mocks.db.circle.findFirst.mockResolvedValue({ id: "circle", creatorId: "owner", visibility: "PUBLIC", members: [{ status: "ACTIVE", role: "MODERATOR" }] });
    await expect(updateDiscussionPost("moderator", "post", { body: "Replacing someone else's writing." })).rejects.toMatchObject({ status: 403 });
    expect(mocks.evaluate).not.toHaveBeenCalled(); expect(mocks.db.circlePost.update).not.toHaveBeenCalled();
  });

  it("limits pin/lock to moderators and resolution to question author or moderator", async () => {
    await expect(updateDiscussionPost("author", "post", { isPinned: true })).rejects.toMatchObject({ status: 403 });
    await expect(updateDiscussionPost("reader", "post", { isResolved: true })).rejects.toMatchObject({ status: 403 });
    mocks.db.circle.findFirst.mockResolvedValue({ id: "circle", creatorId: "owner", visibility: "PUBLIC", members: [{ status: "ACTIVE", role: "MODERATOR" }] });
    await updateDiscussionPost("moderator", "post", { isPinned: true, isLocked: true, isResolved: true });
    expect(mocks.db.circlePost.update).toHaveBeenCalledWith({ where: { id: "post" }, data: { isPinned: true, isLocked: true, isResolved: true } });
    expect(mocks.moderated).not.toHaveBeenCalled();
  });

  it("rejects resolving a non-question and detects edits made during provider evaluation", async () => {
    mocks.db.circlePost.findFirst.mockResolvedValueOnce({ ...post, type: "DISCUSSION" });
    await expect(updateDiscussionPost("author", "post", { isResolved: true })).rejects.toMatchObject({ status: 400 });
    mocks.evaluate.mockImplementation(async () => { mocks.db.circlePost.findFirst.mockResolvedValue({ ...post, updatedAt: new Date(date.getTime() + 10) }); return {}; });
    await expect(updateDiscussionPost("author", "post", { body: "My later edit needs conflict protection." })).rejects.toMatchObject({ status: 409 });
    expect(mocks.db.circlePost.update).not.toHaveBeenCalled();
  });

  it("rechecks membership after provider latency before creating a discussion", async () => {
    mocks.evaluate.mockImplementation(async () => { mocks.db.circle.findFirst.mockResolvedValue({ id: "circle", creatorId: "owner", visibility: "PUBLIC", members: [] }); return {}; });
    await expect(createDiscussionPost("author", "circle", { type: "DISCUSSION", body: "A post while membership is being removed." })).rejects.toMatchObject({ status: 403 });
    expect(mocks.db.circlePost.create).not.toHaveBeenCalled();
  });

  it("rejects comments on a locked discussion before moderation and rechecks locks before commit", async () => {
    mocks.db.circlePost.findFirst.mockResolvedValueOnce({ ...post, isLocked: true });
    await expect(createDiscussionComment("author", "post", { body: "A comment." })).rejects.toMatchObject({ status: 403 });
    expect(mocks.evaluate).not.toHaveBeenCalled();
    mocks.evaluate.mockImplementation(async () => { mocks.db.circlePost.findFirst.mockResolvedValue({ ...post, isLocked: true }); return {}; });
    await expect(createDiscussionComment("author", "post", { body: "A comment while locking." })).rejects.toMatchObject({ status: 403 });
    expect(mocks.db.circleComment.create).not.toHaveBeenCalled();
  });

  it("rejects cross-post and deeper nested replies", async () => {
    mocks.db.circleComment.findFirst.mockResolvedValueOnce({ ...comment, postId: "other-post" });
    await expect(createDiscussionComment("author", "post", { body: "A cross-post reply.", parentId: "comment" })).rejects.toMatchObject({ status: 404 });
    mocks.db.circleComment.findFirst.mockResolvedValue({ ...comment, parentId: "root" });
    await expect(createDiscussionComment("author", "post", { body: "A nested reply.", parentId: "comment" })).rejects.toMatchObject({ status: 400 });
    expect(mocks.db.circleComment.create).not.toHaveBeenCalled();
  });

  it("hides replies if their parent author is moderation-restricted", async () => {
    mocks.db.circleComment.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => where.id === "root" ? { ...comment, id: "root", authorId: "hidden-author" } : { ...comment, parentId: "root" });
    mocks.db.contentRestriction.findFirst.mockImplementation(async ({ where }: { where: { subjectType: string; subjectId: string } }) => where.subjectType === "USER" && where.subjectId === "hidden-author" ? { id: "restriction" } : null);
    await expect(updateDiscussionComment("author", "comment", { body: "A protected reply edit." })).rejects.toMatchObject({ status: 404 });
    expect(mocks.db.circleComment.update).not.toHaveBeenCalled();
  });

  it("deletes only the authorized comment and leaves child preservation to the SetNull relation", async () => {
    await deleteDiscussionComment("author", "comment");
    expect(mocks.db.circleComment.delete).toHaveBeenCalledWith({ where: { id: "comment" } });
    expect(mocks.db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "CIRCLE_COMMENT_DELETED", entityId: "comment" }) }));
  });

  it("persists desired reaction states with unique upserts and membership authorization", async () => {
    await setDiscussionReaction("reader", "post", "post", true);
    await setDiscussionReaction("reader", "post", "post", true);
    expect(mocks.db.circlePostReaction.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.db.circlePostReaction.upsert).toHaveBeenLastCalledWith({ where: { postId_userId: { postId: "post", userId: "reader" } }, create: { postId: "post", userId: "reader" }, update: {} });
    await setDiscussionReaction("reader", "comment", "comment", false);
    expect(mocks.db.circleCommentReaction.deleteMany).toHaveBeenCalledWith({ where: { commentId: "comment", userId: "reader" } });
    mocks.db.circle.findFirst.mockResolvedValue({ id: "circle", creatorId: "owner", visibility: "PUBLIC", members: [] });
    await expect(setDiscussionSaved("outsider", "post", true)).rejects.toMatchObject({ status: 403 });
    expect(mocks.db.circlePostSave.upsert).not.toHaveBeenCalled();
  });

  it("rejects malformed and unavailable cursors instead of crossing visibility boundaries", async () => {
    await expect(listDiscussionPosts("reader", "circle", { cursor: "not a valid cursor!" })).rejects.toMatchObject({ status: 400 });
    mocks.db.circlePost.findFirst.mockResolvedValue(null);
    await expect(listDiscussionPosts("reader", "circle", { cursor: Buffer.from("hidden-post").toString("base64url") })).rejects.toMatchObject({ status: 400 });
    expect(mocks.db.circlePost.findMany).not.toHaveBeenCalled();
  });

  it("paginates only root comments by default and strips unsanitized comment content", async () => {
    const result = await listDiscussionComments("reader", "post", { limit: 1 });
    expect(result.comments[0]).not.toHaveProperty("body");
    expect(result.nextCursor).toBeNull();
    expect(mocks.db.circleComment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { AND: [expect.objectContaining({ AND: [expect.any(Object), { postId: "post", parentId: null }] }), {}] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2 }));
  });
});

describe("discussion input contracts", () => {
  it("validates bounded filters, pagination, booleans and update fields", () => {
    expect(circleDiscussionQuerySchema.parse({ view: "unanswered", sort: "oldest", limit: "5" })).toMatchObject({ view: "unanswered", sort: "oldest", limit: 5 });
    for (const input of [{ limit: "0" }, { limit: "51" }, { q: "x".repeat(201) }, { view: "admin" }, { sort: "random" }, { extra: true }]) expect(circleDiscussionQuerySchema.safeParse(input).success).toBe(false);
    expect(circleDiscussionUpdateSchema.safeParse({}).success).toBe(false);
    expect(circleDiscussionUpdateSchema.safeParse({ authorId: "other" }).success).toBe(false);
    expect(circleDiscussionCommentQuerySchema.safeParse({ parentId: "root", limit: "100" }).success).toBe(true);
    expect(circleDiscussionCommentSchema.safeParse({ body: "Reply", parentId: "root" }).success).toBe(true);
    expect(circleDiscussionCommentSchema.safeParse({ body: " " }).success).toBe(false);
    expect(circleDiscussionReactionSchema.safeParse({ active: "true" }).success).toBe(false);
    expect(circleDiscussionSaveSchema.safeParse({ saved: "false" }).success).toBe(false);
  });
});
