import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { SignalAuthor, SignalComment, SignalPost, SignalVisibility } from "@/domain/feed";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import type { SignalCommentQuery, SignalCreateInput, SignalFeedQuery, SignalUpdateInput } from "@/lib/validation/feed";
import { publicActorWhere } from "./user-eligibility";
import { activeRestrictionSet, assertModeratedSubjectVisible, identityModerationSubjects, projectModeratedIdentity, type ActiveRestrictionSet } from "./moderation-projection-service";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { evaluateContent } from "./moderation-policy";
import { attachFeedImages, deleteFeedImages, feedImageInclude, lockFeedImageOwner, projectFeedImages } from "./feed-media-service";

type Database = Prisma.TransactionClient;
const identitySelect = Prisma.validator<Prisma.UserSelect>()({ id: true, profile: true, preference: true, profilePrivacy: true, discoverable: true, discoveryMode: true });
type Identity = Prisma.UserGetPayload<{ select: typeof identitySelect }>;
type Context = { userId: string; connected: Set<string>; sent: Set<string>; received: Set<string>; restrictions: ActiveRestrictionSet };
const restrictionTypes = ["POST", "POST_COMMENT", ...identityModerationSubjects] as const;
const helpKinds = ["BUILDING", "QUESTION", "LOOKING_FOR", "OFFER"] as const;

async function transact<T>(operation: (db: Database) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); }
    catch (error) { if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") || attempt === 2) throw error; }
  }
  throw new Error("Signal transaction exhausted");
}
const moderatedDatabase = { $transaction: transact };

async function context(db: Database, userId: string): Promise<Context> {
  await assertModeratedSubjectVisible("USER", userId, db);
  if (!await db.user.findFirst({ where: { id: userId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true }, select: { id: true } })) throw forbidden("An active, verified account is required");
  const [restrictions, connections, pending] = await Promise.all([
    activeRestrictionSet(restrictionTypes, db),
    db.connection.findMany({ where: { status: "ACTIVE", OR: [{ userAId: userId }, { userBId: userId }] }, select: { userAId: true, userBId: true } }),
    db.connectionRequest.findMany({ where: { status: "PENDING", OR: [{ senderId: userId }, { receiverId: userId }] }, select: { senderId: true, receiverId: true } }),
  ]);
  return { userId, restrictions, connected: new Set(connections.map((row) => row.userAId === userId ? row.userBId : row.userAId)), sent: new Set(pending.filter((row) => row.senderId === userId).map((row) => row.receiverId)), received: new Set(pending.filter((row) => row.receiverId === userId).map((row) => row.senderId)) };
}
function actorWhere(ctx: Context): Prisma.UserWhereInput {
  return { ...publicActorWhere(ctx.userId), id: { notIn: [...ctx.restrictions.ids("USER")] } };
}
function rootPostWhere(ctx: Context, publicOnly = false): Prisma.PostWhereInput {
  return { id: { notIn: [...ctx.restrictions.ids("POST")] }, author: actorWhere(ctx),
    ...(publicOnly ? { visibility: "PUBLIC" } : { OR: [{ authorId: ctx.userId }, { visibility: "PUBLIC" }, { visibility: "CONNECTIONS_ONLY", authorId: { in: [...ctx.connected] } }] }),
  };
}
/** Reposts never retain access to a private, moderated, blocked or deleted original. */
function postWhere(ctx: Context): Prisma.PostWhereInput {
  return { AND: [rootPostWhere(ctx), { OR: [{ repostOfId: null }, { original: { ...rootPostWhere(ctx, true), repostOfId: null } }] }] };
}
function commentWhere(ctx: Context): Prisma.PostCommentWhereInput {
  return { id: { notIn: [...ctx.restrictions.ids("POST_COMMENT")] }, author: actorWhere(ctx),
    OR: [{ parentId: null }, { parent: { id: { notIn: [...ctx.restrictions.ids("POST_COMMENT")] }, author: actorWhere(ctx) } }],
  };
}
function postInclude(ctx: Context) {
  return { author: { select: identitySelect }, images: feedImageInclude, reactions: { where: { userId: ctx.userId }, select: { userId: true } }, saves: { where: { userId: ctx.userId }, select: { userId: true } },
    _count: { select: { comments: { where: commentWhere(ctx) }, reactions: { where: { user: actorWhere(ctx) } }, reposts: { where: rootPostWhere(ctx) } } },
  } satisfies Prisma.PostInclude;
}
function commentInclude(ctx: Context) {
  return { author: { select: identitySelect }, reactions: { where: { userId: ctx.userId }, select: { userId: true } },
    _count: { select: { replies: { where: commentWhere(ctx) }, reactions: { where: { user: actorWhere(ctx) } } } },
  } satisfies Prisma.PostCommentInclude;
}
type PostRecord = Prisma.PostGetPayload<{ include: ReturnType<typeof postInclude> }>;
type CommentRecord = Prisma.PostCommentGetPayload<{ include: ReturnType<typeof commentInclude> }>;

function identity(raw: Identity, ctx: Context): SignalAuthor {
  const user = projectModeratedIdentity(raw, ctx.restrictions);
  const privacy = new Map(user.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const visible = (field: string) => {
    const rule = privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "MATCHING_ONLY";
    return user.id === ctx.userId || rule === "PUBLIC" || (rule === "CONNECTIONS_ONLY" && ctx.connected.has(user.id));
  };
  return { id: user.id, profile: { firstName: visible("name") ? user.profile?.firstName ?? null : null, lastName: visible("name") ? user.profile?.lastName ?? null : null, headline: visible("headline") ? user.profile?.headline ?? null : null, avatarUrl: visible("avatarUrl") ? user.profile?.avatarUrl ?? null : null } };
}
function projectPost(post: PostRecord, ctx: Context, original?: SignalPost): SignalPost {
  const own = post.authorId === ctx.userId;
  const connectionStatus = ctx.connected.has(post.authorId) ? "CONNECTED" : ctx.sent.has(post.authorId) ? "PENDING_SENT" : ctx.received.has(post.authorId) ? "PENDING_RECEIVED" : "NONE";
  return { id: post.id, kind: post.kind, sanitizedBody: post.sanitizedBody, topics: post.topics, linkUrl: post.linkUrl,
    visibility: post.visibility as SignalVisibility, createdAt: post.createdAt.toISOString(), editedAt: post.editedAt?.toISOString() ?? null,
    isResolved: post.isResolved, commentsLocked: post.commentsLocked, author: identity(post.author, ctx),
    images: projectFeedImages(post.images, ctx.restrictions.ids("STORAGE_OBJECT")),
    viewer: { canEdit: own, canDelete: own, canComment: !post.commentsLocked, canReact: true, canReport: !own,
      canRepost: !own && post.visibility === "PUBLIC" && !post.repostOfId,
      canHelp: !own && !post.isResolved && helpKinds.some((kind) => kind === post.kind) && connectionStatus === "NONE" && post.author.discoverable && post.author.discoveryMode === "VISIBLE" && post.author.preference?.messagingPermission === "REQUESTS" && post.author.preference.defaultProfileVisibility !== "PRIVATE", connectionStatus },
    reaction: { count: post._count.reactions, active: post.reactions.length > 0 }, saved: post.saves.length > 0,
    _count: { comments: post._count.comments, reposts: post.visibility === "PUBLIC" && !post.repostOfId ? post._count.reposts : 0 },
    ...(original ? { original } : {}),
  };
}
function projectComment(comment: CommentRecord, ctx: Context, post: { authorId: string; commentsLocked: boolean }): SignalComment {
  const own = comment.authorId === ctx.userId;
  return { id: comment.id, postId: comment.postId, parentId: comment.parentId, sanitizedBody: comment.sanitizedBody,
    createdAt: comment.createdAt.toISOString(), editedAt: comment.editedAt?.toISOString() ?? null, author: identity(comment.author, ctx),
    viewer: { canEdit: own, canDelete: own || post.authorId === ctx.userId, canComment: !post.commentsLocked && !comment.parentId, canReact: true, canReport: !own },
    reaction: { count: comment._count.reactions, active: comment.reactions.length > 0 }, _count: { replies: comment._count.replies } };
}
async function accessiblePost(db: Database, ctx: Context, id: string) {
  const record = await db.post.findFirst({ where: { AND: [postWhere(ctx), { id }] }, include: postInclude(ctx) });
  if (!record) throw notFound("Signal");
  return record;
}
async function accessibleComment(db: Database, ctx: Context, id: string) {
  const record = await db.postComment.findFirst({ where: { AND: [commentWhere(ctx), { id }] }, include: commentInclude(ctx) });
  if (!record) throw notFound("Comment");
  const post = await accessiblePost(db, ctx, record.postId);
  return { record, post };
}
async function projectPosts(db: Database, ctx: Context, records: PostRecord[]) {
  const ids = [...new Set(records.flatMap((row) => row.repostOfId ? [row.repostOfId] : []))];
  const originals = ids.length ? await db.post.findMany({ where: { AND: [rootPostWhere(ctx, true), { id: { in: ids }, repostOfId: null }] }, include: postInclude(ctx) }) : [];
  const map = new Map(originals.map((post) => [post.id, projectPost(post, ctx)]));
  return records.flatMap((post) => post.repostOfId && !map.has(post.repostOfId) ? [] : [projectPost(post, ctx, post.repostOfId ? map.get(post.repostOfId) : undefined)]);
}
async function postDTO(db: Database, userId: string, id: string) {
  const ctx = await context(db, userId);
  const result = (await projectPosts(db, ctx, [await accessiblePost(db, ctx, id)]))[0];
  if (!result) throw notFound("Signal");
  return result;
}
async function commentDTO(db: Database, userId: string, id: string) {
  const ctx = await context(db, userId); const { record, post } = await accessibleComment(db, ctx, id);
  return projectComment(record, ctx, post);
}
function encodeCursor(row: { id: string; createdAt: Date }) { return Buffer.from(JSON.stringify([row.createdAt.toISOString(), row.id])).toString("base64url"); }
function decodeCursor(value: string): { id: string; createdAt: Date } {
  try {
    if (!/^[A-Za-z0-9_-]{1,600}$/.test(value)) throw new Error();
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2 || typeof decoded[0] !== "string" || typeof decoded[1] !== "string" || !decoded[1] || decoded[1].length > 200) throw new Error();
    const result = { createdAt: new Date(decoded[0]), id: decoded[1] };
    if (!Number.isFinite(result.createdAt.getTime()) || encodeCursor(result) !== value) throw new Error();
    return result;
  } catch { throw badRequest("Invalid Signals cursor. Refresh the list."); }
}
function afterCursor(cursor?: string, oldest = false): Prisma.PostWhereInput {
  if (!cursor) return {};
  const anchor = decodeCursor(cursor);
  return { OR: [{ createdAt: oldest ? { gt: anchor.createdAt } : { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: oldest ? { gt: anchor.id } : { lt: anchor.id } }] };
}
function clean(value: string, maximum: number, allowEmpty = false) {
  const body = sanitizePlainText(value, maximum);
  if (!body && !allowEmpty) throw badRequest("Write something before publishing");
  return body;
}
async function audit(db: Database, userId: string, action: string, id: string, comment = false) {
  await db.auditLog.create({ data: { actorId: userId, action, entityType: comment ? "PostComment" : "Post", entityId: id } });
}

export async function listSignalFeed(userId: string, options: SignalFeedQuery) {
  const ctx = await context(prisma, userId);
  const filters: Prisma.PostWhereInput[] = [postWhere(ctx), afterCursor(options.cursor)];
  if (options.kind) filters.push({ kind: options.kind });
  if (options.view === "mine") filters.push({ authorId: userId });
  if (options.view === "connections") filters.push({ authorId: { in: [...ctx.connected] } });
  if (options.view === "saved") filters.push({ saves: { some: { userId } } });
  if (options.view === "help") filters.push({ kind: { in: [...helpKinds] }, isResolved: false, authorId: { not: userId } });
  if (options.q) filters.push({ OR: [{ sanitizedBody: { contains: options.q, mode: "insensitive" } }, { topics: { has: options.q.toLowerCase() } }] });
  const rows = await prisma.post.findMany({ where: { AND: filters }, include: postInclude(ctx), orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: options.limit + 1 });
  const page = rows.slice(0, options.limit);
  return { posts: await projectPosts(prisma, ctx, page), nextCursor: rows.length > options.limit ? encodeCursor(page.at(-1)!) : null };
}
export async function getSignalPost(userId: string, id: string) { return postDTO(prisma, userId, id); }
export async function assertSignalReadable(db: Database, userId: string, id: string): Promise<void> {
  await accessiblePost(db, await context(db, userId), id);
}
export async function createSignalPost(userId: string, input: SignalCreateInput) {
  await context(prisma, userId);
  const id = randomUUID(); const body = clean(input.body, 5_000);
  const { images, ...fields } = input;
  const content = [body, ...input.topics, input.linkUrl ?? "", ...(images ?? []).map((image) => image.altText ?? "")].join("\n");
  return executeModeratedMutation({ database: moderatedDatabase,
    evaluate: () => evaluateContent({ actorId: userId, surface: "SOCIAL_POST", sourceId: id, content }), subject: { type: "POST", id }, evidence: { content },
    authorize: async (db) => { if (images?.length) await lockFeedImageOwner(db, userId); await context(db, userId); },
    publish: async (db) => { await db.post.create({ data: { id, authorId: userId, ...fields, body, sanitizedBody: body } }); if (images?.length) await attachFeedImages(db, userId, id, images); await audit(db, userId, "POST_CREATED", id); return postDTO(db, userId, id); },
  });
}
export async function updateSignalPost(userId: string, id: string, input: SignalUpdateInput) {
  const before = await accessiblePost(prisma, await context(prisma, userId), id);
  if (before.authorId !== userId) throw forbidden("Only the author can edit this signal");
  if (before.repostOfId && (input.kind !== undefined || input.topics !== undefined || input.linkUrl !== undefined || input.images !== undefined)) throw badRequest("Edit the repost commentary, not the original signal");
  const { images, ...fields } = input;
  const body = input.body === undefined ? before.sanitizedBody : clean(input.body, 5_000);
  const contentEdit = input.body !== undefined || input.kind !== undefined || input.topics !== undefined || input.linkUrl !== undefined || images !== undefined;
  const authorize = async (db: Database) => {
    if (images !== undefined) await lockFeedImageOwner(db, userId);
    const current = await accessiblePost(db, await context(db, userId), id);
    if (current.authorId !== userId) throw forbidden("Only the author can edit this signal");
    if (current.updatedAt.getTime() !== before.updatedAt.getTime()) throw conflict("This signal changed. Refresh before editing again.");
  };
  const publish = async (db: Database) => {
    await db.post.update({ where: { id }, data: { ...fields, ...(contentEdit ? { body, sanitizedBody: body, editedAt: new Date() } : {}) } });
    if (images !== undefined) await attachFeedImages(db, userId, id, images);
    await audit(db, userId, "POST_UPDATED", id); return postDTO(db, userId, id);
  };
  if (!contentEdit) return transact(async (db) => { await authorize(db); return publish(db); });
  const content = [body, ...(input.topics ?? before.topics), input.linkUrl === undefined ? before.linkUrl ?? "" : input.linkUrl ?? "", ...(images ?? []).map((image) => image.altText ?? "")].join("\n");
  return executeModeratedMutation({ database: moderatedDatabase, evaluate: () => evaluateContent({ actorId: userId, surface: "SOCIAL_POST", sourceId: id, content }), subject: { type: "POST", id }, evidence: { content }, authorize, publish });
}
export async function deleteSignalPost(userId: string, id: string) {
  return transact(async (db) => {
    await lockFeedImageOwner(db, userId);
    const ctx = await context(db, userId);
    // Owners can remove their own repost even after its original became private.
    const post = await db.post.findFirst({ where: { id, authorId: userId }, select: { id: true } });
    if (!post) { await accessiblePost(db, ctx, id); throw forbidden("Only the author can delete this signal"); }
    const cascadePosts = await db.post.findMany({ where: { OR: [{ id }, { repostOfId: id }] }, select: { id: true } });
    await deleteFeedImages(db, cascadePosts.map((post) => post.id));
    await db.post.delete({ where: { id } }); await audit(db, userId, "POST_DELETED", id); return { deleted: true as const };
  });
}
export async function setSignalReaction(userId: string, id: string, active: boolean) {
  return transact(async (db) => {
    await accessiblePost(db, await context(db, userId), id);
    if (active) await db.postReaction.upsert({ where: { postId_userId: { postId: id, userId } }, create: { postId: id, userId }, update: {} });
    else await db.postReaction.deleteMany({ where: { postId: id, userId } });
    return postDTO(db, userId, id);
  });
}
export async function setSignalSaved(userId: string, id: string, saved: boolean) {
  return transact(async (db) => {
    await accessiblePost(db, await context(db, userId), id);
    if (saved) await db.postSave.upsert({ where: { postId_userId: { postId: id, userId } }, create: { postId: id, userId }, update: {} });
    else await db.postSave.deleteMany({ where: { postId: id, userId } });
    return postDTO(db, userId, id);
  });
}
export async function repostSignal(userId: string, targetId: string, commentary = "") {
  const before = await accessiblePost(prisma, await context(prisma, userId), targetId);
  if (before.visibility !== "PUBLIC" || before.repostOfId || before.authorId === userId) throw badRequest("Only another person's original public signal can be reposted");
  const existing = await prisma.post.findUnique({ where: { authorId_repostOfId: { authorId: userId, repostOfId: targetId } }, select: { id: true } });
  if (existing) return postDTO(prisma, userId, existing.id);
  const id = randomUUID(); const body = clean(commentary, 5_000, true);
  const concurrentlyPublished = new Error("Signal repost was already published");
  return executeModeratedMutation({ database: moderatedDatabase,
    evaluate: () => evaluateContent({ actorId: userId, surface: "SOCIAL_POST", sourceId: id, content: body || "Shared a public signal" }), subject: { type: "POST", id }, evidence: { content: body },
    authorize: async (db) => { const original = await accessiblePost(db, await context(db, userId), targetId); if (original.visibility !== "PUBLIC" || original.repostOfId || original.authorId === userId) throw notFound("Public signal"); },
    publish: async (db) => {
      const post = await db.post.upsert({ where: { authorId_repostOfId: { authorId: userId, repostOfId: targetId } }, create: { id, authorId: userId, repostOfId: targetId, body, sanitizedBody: body, visibility: "PUBLIC", kind: "UPDATE" }, update: {} });
      // A retry may find another tab's committed repost. Roll this evaluation
      // back instead of attaching moderation evidence to an uncreated ID.
      if (post.id !== id) throw concurrentlyPublished;
      await audit(db, userId, "POST_REPOSTED", post.id); return postDTO(db, userId, post.id);
    },
  }).catch(async (error: unknown) => {
    if (error !== concurrentlyPublished) throw error;
    const current = await prisma.post.findUnique({ where: { authorId_repostOfId: { authorId: userId, repostOfId: targetId } }, select: { id: true } });
    if (!current) throw conflict("This repost changed. Refresh and try again.");
    return postDTO(prisma, userId, current.id);
  });
}
export async function listSignalComments(userId: string, postId: string, options: SignalCommentQuery) {
  const ctx = await context(prisma, userId); const post = await accessiblePost(prisma, ctx, postId);
  if (options.parentId) { const parent = await accessibleComment(prisma, ctx, options.parentId); if (parent.record.postId !== postId || parent.record.parentId) throw notFound("Comment thread"); }
  const after = afterCursor(options.cursor, true) as Prisma.PostCommentWhereInput;
  const rows = await prisma.postComment.findMany({ where: { AND: [commentWhere(ctx), { postId, parentId: options.parentId ?? null }, after] }, include: commentInclude(ctx), orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: options.limit + 1 });
  const page = rows.slice(0, options.limit);
  return { comments: page.map((row) => projectComment(row, ctx, post)), nextCursor: rows.length > options.limit ? encodeCursor(page.at(-1)!) : null };
}
export async function createSignalComment(userId: string, postId: string, input: { body: string; parentId?: string }) {
  const authorize = async (db: Database) => {
    const ctx = await context(db, userId); const post = await accessiblePost(db, ctx, postId);
    if (post.commentsLocked) throw forbidden("Comments are closed for this signal");
    if (input.parentId) { const parent = await accessibleComment(db, ctx, input.parentId); if (parent.record.postId !== postId) throw notFound("Comment thread"); if (parent.record.parentId) throw badRequest("Reply to a top-level comment on this signal"); }
  };
  await authorize(prisma);
  const id = randomUUID(); const body = clean(input.body, 3_000);
  return executeModeratedMutation({ database: moderatedDatabase, evaluate: () => evaluateContent({ actorId: userId, surface: "SOCIAL_COMMENT", sourceId: id, content: body }), subject: { type: "POST_COMMENT", id }, evidence: { content: body }, authorize,
    publish: async (db) => { await db.postComment.create({ data: { id, postId, authorId: userId, parentId: input.parentId, body, sanitizedBody: body } }); await audit(db, userId, "POST_COMMENT_CREATED", id, true); return commentDTO(db, userId, id); },
  });
}
export async function updateSignalComment(userId: string, id: string, input: { body: string }) {
  const before = await accessibleComment(prisma, await context(prisma, userId), id);
  if (before.record.authorId !== userId) throw forbidden("Only the author can edit this comment");
  const body = clean(input.body, 3_000);
  return executeModeratedMutation({ database: moderatedDatabase, evaluate: () => evaluateContent({ actorId: userId, surface: "SOCIAL_COMMENT", sourceId: id, content: body }), subject: { type: "POST_COMMENT", id }, evidence: { content: body },
    authorize: async (db) => { const current = await accessibleComment(db, await context(db, userId), id); if (current.record.authorId !== userId) throw forbidden("Only the author can edit this comment"); if (current.record.updatedAt.getTime() !== before.record.updatedAt.getTime()) throw conflict("This comment changed. Refresh before editing again."); },
    publish: async (db) => { await db.postComment.update({ where: { id }, data: { body, sanitizedBody: body, editedAt: new Date() } }); await audit(db, userId, "POST_COMMENT_UPDATED", id, true); return commentDTO(db, userId, id); },
  });
}
export async function deleteSignalComment(userId: string, id: string) {
  return transact(async (db) => {
    const { record, post } = await accessibleComment(db, await context(db, userId), id);
    if (record.authorId !== userId && post.authorId !== userId) throw forbidden("Only the comment or signal author can delete this comment");
    await db.postComment.delete({ where: { id } }); await audit(db, userId, "POST_COMMENT_DELETED", id, true); return { deleted: true as const };
  });
}
export async function setSignalCommentReaction(userId: string, id: string, active: boolean) {
  return transact(async (db) => {
    await accessibleComment(db, await context(db, userId), id);
    if (active) await db.postCommentReaction.upsert({ where: { commentId_userId: { commentId: id, userId } }, create: { commentId: id, userId }, update: {} });
    else await db.postCommentReaction.deleteMany({ where: { commentId: id, userId } });
    return commentDTO(db, userId, id);
  });
}
/** Reports use the same access rules and snapshot as the feed, not a looser ID lookup. */
export async function signalReportTarget(db: Database, userId: string, type: "POST" | "POST_COMMENT", id: string) {
  const ctx = await context(db, userId);
  const record = type === "POST" ? await accessiblePost(db, ctx, id) : (await accessibleComment(db, ctx, id)).record;
  return { authorId: record.authorId };
}
