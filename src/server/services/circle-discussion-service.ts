import { randomUUID } from "node:crypto";
import { Prisma, type PostType } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import type { CircleDiscussionUpdate } from "@/lib/validation/community";
import { publicActorWhere } from "./user-eligibility";
import { activeRestrictionSet, assertModeratedSubjectVisible, identityModerationSubjects, projectModeratedIdentity, type ActiveRestrictionSet } from "./moderation-projection-service";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { evaluateContent } from "./moderation-policy";
import { appendEngagementEvents, createNotificationWithEvent } from "./engagement-outbox";

type Database = Prisma.TransactionClient;
const identitySelect = Prisma.validator<Prisma.UserSelect>()({ id: true, profile: true, preference: true, profilePrivacy: true });
type Identity = Prisma.UserGetPayload<{ select: typeof identitySelect }>;
type Access = { circleId: string; member: boolean; moderator: boolean };
const restrictionTypes = ["CIRCLE", "CIRCLE_POST", "CIRCLE_COMMENT", ...identityModerationSubjects] as const;

function identity(raw: Identity, restrictions: ActiveRestrictionSet) {
  const user = projectModeratedIdentity(raw, restrictions);
  const privacy = new Map(user.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const visible = (field: string) => (privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "MATCHING_ONLY") === "PUBLIC";
  return { id: user.id, profile: { firstName: visible("name") ? user.profile?.firstName ?? null : null, lastName: visible("name") ? user.profile?.lastName ?? null : null, headline: visible("headline") ? user.profile?.headline ?? null : null, avatarUrl: visible("avatarUrl") ? user.profile?.avatarUrl ?? null : null } };
}

async function transact<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); }
    catch (error) { if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") || attempt === 2) throw error; }
  }
  throw new Error("Discussion transaction exhausted");
}
const moderatedDatabase = { $transaction: transact };

async function circleAccess(db: Database, userId: string, circleId: string, write = false): Promise<Access> {
  await assertModeratedSubjectVisible("USER", userId, db);
  if (!await db.user.findFirst({ where: { id: userId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true }, select: { id: true } })) throw forbidden("An active account is required");
  await assertModeratedSubjectVisible("CIRCLE", circleId, db);
  const circle = await db.circle.findFirst({ where: { id: circleId, creator: publicActorWhere(userId) }, select: { id: true, creatorId: true, visibility: true, members: { where: { userId }, select: { status: true, role: true } } } });
  if (!circle) throw notFound("Circle");
  await assertModeratedSubjectVisible("USER", circle.creatorId, db);
  const member = circle.members[0]?.status === "ACTIVE";
  if (!member && circle.visibility !== "PUBLIC") throw notFound("Circle");
  if (write && !member) throw forbidden("Join this Circle before participating");
  return { circleId, member, moderator: member && ["OWNER", "MODERATOR"].includes(circle.members[0]!.role) };
}

async function postAccess(db: Database, userId: string, id: string, write = false) {
  await assertModeratedSubjectVisible("CIRCLE_POST", id, db);
  const post = await db.circlePost.findFirst({ where: { id, author: publicActorWhere(userId) } });
  if (!post) throw notFound("Discussion");
  await assertModeratedSubjectVisible("USER", post.authorId, db);
  const access = await circleAccess(db, userId, post.circleId, write);
  return { post, access };
}
async function commentAccess(db: Database, userId: string, id: string, write = false) {
  await assertModeratedSubjectVisible("CIRCLE_COMMENT", id, db);
  const comment = await db.circleComment.findFirst({ where: { id, author: publicActorWhere(userId) } });
  if (!comment) throw notFound("Comment");
  await assertModeratedSubjectVisible("USER", comment.authorId, db);
  const { post, access } = await postAccess(db, userId, comment.postId, write);
  if (comment.parentId) {
    await assertModeratedSubjectVisible("CIRCLE_COMMENT", comment.parentId, db);
    const parent = await db.circleComment.findFirst({ where: { id: comment.parentId, postId: post.id, author: publicActorWhere(userId) }, select: { id: true, authorId: true } });
    if (!parent) throw notFound("Comment");
    await assertModeratedSubjectVisible("USER", parent.authorId, db);
  }
  return { comment, post, access };
}
function visibleActor(userId: string, restrictions: ActiveRestrictionSet): Prisma.UserWhereInput {
  return { ...publicActorWhere(userId), id: { notIn: [...restrictions.ids("USER")] } };
}
function visibleComments(userId: string, restrictions: ActiveRestrictionSet): Prisma.CircleCommentWhereInput {
  return { id: { notIn: [...restrictions.ids("CIRCLE_COMMENT")] }, author: visibleActor(userId, restrictions), OR: [{ parentId: null }, { parent: { id: { notIn: [...restrictions.ids("CIRCLE_COMMENT")] }, author: visibleActor(userId, restrictions) } }] };
}
function postInclude(userId: string, restrictions: ActiveRestrictionSet) {
  return {
    author: { select: identitySelect },
    reactions: { where: { userId }, select: { userId: true } },
    saves: { where: { userId }, select: { userId: true } },
    _count: { select: { comments: { where: visibleComments(userId, restrictions) }, reactions: { where: { user: visibleActor(userId, restrictions) } } } },
  } satisfies Prisma.CirclePostInclude;
}
function commentInclude(userId: string, restrictions: ActiveRestrictionSet) {
  return {
    author: { select: identitySelect }, reactions: { where: { userId }, select: { userId: true } },
    _count: { select: { replies: { where: visibleComments(userId, restrictions) }, reactions: { where: { user: visibleActor(userId, restrictions) } } } },
  } satisfies Prisma.CircleCommentInclude;
}
type PostRecord = Prisma.CirclePostGetPayload<{ include: ReturnType<typeof postInclude> }>;
type CommentRecord = Prisma.CircleCommentGetPayload<{ include: ReturnType<typeof commentInclude> }>;
function projectPost(post: PostRecord, userId: string, access: Access, restrictions: ActiveRestrictionSet) {
  const own = post.authorId === userId;
  return {
    id: post.id, circleId: post.circleId, type: post.type, title: post.title, sanitizedBody: post.sanitizedBody,
    createdAt: post.createdAt, updatedAt: post.updatedAt, editedAt: post.editedAt, isPinned: post.isPinned, isLocked: post.isLocked, isResolved: post.isResolved,
    author: identity(post.author, restrictions), _count: { comments: post._count.comments },
    viewer: { canEdit: access.member && own, canDelete: access.member && (own || access.moderator), canModerate: access.moderator, canComment: access.member && !post.isLocked, canReact: access.member, canSave: access.member, canResolve: access.member && post.type === "QUESTION" && (own || access.moderator), canReport: !own },
    reaction: { count: post._count.reactions, active: post.reactions.length > 0 }, saved: post.saves.length > 0,
  };
}
function projectComment(comment: CommentRecord, userId: string, post: { isLocked: boolean }, access: Access, restrictions: ActiveRestrictionSet) {
  const own = comment.authorId === userId;
  return { id: comment.id, postId: comment.postId, parentId: comment.parentId, sanitizedBody: comment.sanitizedBody, createdAt: comment.createdAt, updatedAt: comment.updatedAt, editedAt: comment.editedAt, author: identity(comment.author, restrictions), _count: { replies: comment._count.replies }, viewer: { canEdit: access.member && own, canDelete: access.member && (own || access.moderator), canModerate: access.moderator, canComment: access.member && !post.isLocked, canReact: access.member, canReport: !own }, reaction: { count: comment._count.reactions, active: comment.reactions.length > 0 } };
}
async function postDTO(db: Database, userId: string, id: string) {
  const { access } = await postAccess(db, userId, id);
  const restrictions = await activeRestrictionSet(restrictionTypes, db);
  const post = await db.circlePost.findUniqueOrThrow({ where: { id }, include: postInclude(userId, restrictions) });
  return projectPost(post, userId, access, restrictions);
}
async function commentDTO(db: Database, userId: string, id: string) {
  const { post, access } = await commentAccess(db, userId, id);
  const restrictions = await activeRestrictionSet(restrictionTypes, db);
  const comment = await db.circleComment.findUniqueOrThrow({ where: { id }, include: commentInclude(userId, restrictions) });
  return projectComment(comment, userId, post, access, restrictions);
}
function cursorId(cursor: string): string {
  if (!/^[A-Za-z0-9_-]{1,400}$/.test(cursor)) throw badRequest("Invalid discussion cursor");
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  if (!decoded || decoded.length > 200 || Buffer.from(decoded).toString("base64url") !== cursor) throw badRequest("Invalid discussion cursor");
  return decoded;
}
function encodeCursor(id: string) { return Buffer.from(id).toString("base64url"); }
function clean(value: string, maximum: number) {
  const result = sanitizePlainText(value, maximum).trim();
  if (!result) throw badRequest("Content cannot be empty");
  return result;
}
async function audit(db: Database, userId: string, action: string, kind: "CirclePost" | "CircleComment", id: string, circleId: string) {
  await db.auditLog.create({ data: { actorId: userId, action, entityType: kind, entityId: id, metadata: { circleId } } });
}
async function activity(db: Database, userId: string, circleId: string, postId: string, commentId?: string) {
  const members = await db.circleMember.findMany({ where: { circleId, status: "ACTIVE" }, select: { userId: true }, orderBy: { userId: "asc" } });
  await appendEngagementEvents(db, members.map(({ userId: recipientId }) => ({ idempotencyKey: `circle.${commentId ? "comment" : "post"}.created:${commentId ?? postId}:${recipientId}`, recipientId, actorId: userId, type: "CIRCLE_ACTIVITY_CREATED" as const, sourceType: commentId ? "CIRCLE_COMMENT" as const : "CIRCLE_POST" as const, sourceId: commentId ?? postId, payload: { circleId, postId, ...(commentId ? { commentId } : {}) } })));
}
async function commentNotifications(db: Database, userId: string, post: { id: string; circleId: string; authorId: string }, commentId: string, parentId?: string) {
  const parent = parentId ? await db.circleComment.findUnique({ where: { id: parentId }, select: { authorId: true } }) : null;
  const recipients = [...new Set([post.authorId, parent?.authorId].filter((id): id is string => Boolean(id) && id !== userId))];
  if (!recipients.length) return;
  const restrictions = await activeRestrictionSet(identityModerationSubjects, db);
  const members = await db.circleMember.findMany({ where: { circleId: post.circleId, userId: { in: recipients }, status: "ACTIVE", user: visibleActor(userId, restrictions) }, select: { userId: true } });
  for (const { userId: recipientId } of members) {
    await createNotificationWithEvent(db, {
      idempotencyKey: `circle.comment.created:${commentId}:${recipientId}`,
      recipientId, actorId: userId, type: "CIRCLE_ACTIVITY_CREATED", sourceType: "CIRCLE_COMMENT", sourceId: commentId,
      payload: { circleId: post.circleId, postId: post.id, commentId },
      notification: { type: "CIRCLE_ACTIVITY", title: "New Circle reply", body: "Someone replied to a discussion you participate in.", actionUrl: `/circles/${encodeURIComponent(post.circleId)}?post=${encodeURIComponent(post.id)}`, metadata: { circleId: post.circleId, postId: post.id, commentId } },
    });
  }
}

export async function getDiscussionPost(userId: string, id: string) { return postDTO(prisma, userId, id); }
export async function listDiscussionPosts(userId: string, circleId: string, options: { q?: string; type?: PostType; view?: "all" | "mine" | "saved" | "unanswered"; sort?: "newest" | "oldest"; cursor?: string; limit?: number } = {}) {
  const access = await circleAccess(prisma, userId, circleId);
  const restrictions = await activeRestrictionSet(restrictionTypes);
  const limit = Math.min(50, Math.max(1, options.limit ?? 30));
  const oldest = options.sort === "oldest";
  const where: Prisma.CirclePostWhereInput = {
    circleId, id: { notIn: [...restrictions.ids("CIRCLE_POST")] }, author: visibleActor(userId, restrictions),
    ...(options.type ? { AND: [{ type: options.type }] } : {}),
    ...(options.view === "mine" ? { authorId: userId } : {}),
    ...(options.view === "saved" ? { saves: { some: { userId } } } : {}),
    ...(options.view === "unanswered" ? { type: "QUESTION", isResolved: false } : {}),
    ...(options.q ? { OR: [{ title: { contains: options.q, mode: "insensitive" } }, { sanitizedBody: { contains: options.q, mode: "insensitive" } }] } : {}),
  };
  let after: Prisma.CirclePostWhereInput = {};
  if (options.cursor) {
    const anchor = await prisma.circlePost.findFirst({ where: { AND: [where, { id: cursorId(options.cursor) }] }, select: { id: true, createdAt: true, isPinned: true } });
    if (!anchor) throw badRequest("This discussion cursor is no longer available. Refresh the list.");
    const chronological: Prisma.CirclePostWhereInput = { OR: [{ createdAt: oldest ? { gt: anchor.createdAt } : { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: oldest ? { gt: anchor.id } : { lt: anchor.id } }] };
    after = { OR: [...(anchor.isPinned ? [{ isPinned: false }] : []), { isPinned: anchor.isPinned, ...chronological }] };
  }
  const records = await prisma.circlePost.findMany({ where: { AND: [where, after] }, include: postInclude(userId, restrictions), orderBy: [{ isPinned: "desc" }, { createdAt: oldest ? "asc" : "desc" }, { id: oldest ? "asc" : "desc" }], take: limit + 1 });
  const page = records.slice(0, limit);
  return { posts: page.map((post) => projectPost(post, userId, access, restrictions)), nextCursor: records.length > limit ? encodeCursor(page.at(-1)!.id) : null };
}

export async function createDiscussionPost(userId: string, circleId: string, input: { type: PostType; title?: string; body: string }) {
  await circleAccess(prisma, userId, circleId, true);
  const id = randomUUID(); const body = clean(input.body, 8000); const title = input.title ? sanitizePlainText(input.title, 180).trim() : null;
  return executeModeratedMutation({ database: moderatedDatabase, evaluate: () => evaluateContent({ actorId: userId, surface: "CIRCLE_POST", sourceId: id, content: `${title ?? ""}\n${body}` }), subject: { type: "CIRCLE_POST", id }, evidence: { content: `${title ?? ""}\n${body}` },
    authorize: async (db) => { await circleAccess(db, userId, circleId, true); },
    publish: async (db) => { await db.circlePost.create({ data: { id, circleId, authorId: userId, type: input.type, title, body, sanitizedBody: body } }); await activity(db, userId, circleId, id); await audit(db, userId, "CIRCLE_POST_CREATED", "CirclePost", id, circleId); return postDTO(db, userId, id); },
  });
}

function assertPostUpdate(userId: string, post: { authorId: string; type: PostType }, access: Access, input: CircleDiscussionUpdate) {
  if ((input.title !== undefined || input.body !== undefined || input.type !== undefined) && post.authorId !== userId) throw forbidden("Only the author can edit discussion content");
  if ((input.isPinned !== undefined || input.isLocked !== undefined) && !access.moderator) throw forbidden("Only Circle moderators can pin or lock discussions");
  if (input.isResolved !== undefined) {
    if (post.authorId !== userId && !access.moderator) throw forbidden("Only the author or a moderator can resolve this question");
    if ((input.type ?? post.type) !== "QUESTION") throw badRequest("Only questions can be resolved");
  }
}
export async function updateDiscussionPost(userId: string, id: string, input: CircleDiscussionUpdate) {
  const before = await postAccess(prisma, userId, id, true); assertPostUpdate(userId, before.post, before.access, input);
  const contentEdit = input.title !== undefined || input.body !== undefined || input.type !== undefined;
  const title = input.title !== undefined ? sanitizePlainText(input.title, 180).trim() || null : before.post.title;
  const body = input.body !== undefined ? clean(input.body, 8000) : before.post.sanitizedBody;
  const authorize = async (db: Database) => {
    const current = await postAccess(db, userId, id, true); assertPostUpdate(userId, current.post, current.access, input);
    if (current.post.updatedAt.getTime() !== before.post.updatedAt.getTime()) throw conflict("This discussion changed. Refresh before editing again.");
  };
  const publish = async (db: Database) => {
    await db.circlePost.update({ where: { id }, data: { ...(contentEdit ? { title, body, sanitizedBody: body, editedAt: new Date() } : {}), ...(input.type ? { type: input.type, ...(input.type !== "QUESTION" ? { isResolved: false } : {}) } : {}), ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}), ...(input.isLocked !== undefined ? { isLocked: input.isLocked } : {}), ...(input.isResolved !== undefined ? { isResolved: input.isResolved } : {}) } });
    await audit(db, userId, contentEdit ? "CIRCLE_POST_EDITED" : "CIRCLE_POST_UPDATED", "CirclePost", id, before.post.circleId);
    return postDTO(db, userId, id);
  };
  if (!contentEdit) return transact(async (db) => { await authorize(db); return publish(db); });
  return executeModeratedMutation({ database: moderatedDatabase, evaluate: () => evaluateContent({ actorId: userId, surface: "CIRCLE_POST", sourceId: id, content: `${title ?? ""}\n${body}` }), subject: { type: "CIRCLE_POST", id }, evidence: { content: `${title ?? ""}\n${body}` }, authorize, publish });
}
export async function deleteDiscussionPost(userId: string, id: string) {
  return transact(async (db) => {
    const { post, access } = await postAccess(db, userId, id, true);
    if (post.authorId !== userId && !access.moderator) throw forbidden("Only the author or a moderator can delete this discussion");
    await db.circlePost.delete({ where: { id } }); await audit(db, userId, "CIRCLE_POST_DELETED", "CirclePost", id, post.circleId);
    return { deleted: true as const, id };
  });
}

async function parentAccess(db: Database, userId: string, postId: string, parentId: string) {
  const parent = await commentAccess(db, userId, parentId);
  if (parent.comment.postId !== postId) throw notFound("Parent comment");
  if (parent.comment.parentId) throw badRequest("Reply to a top-level comment; nested replies are not supported");
  return parent.comment;
}
export async function listDiscussionComments(userId: string, postId: string, options: { parentId?: string; cursor?: string; limit?: number } = {}) {
  const { post, access } = await postAccess(prisma, userId, postId);
  if (options.parentId) await parentAccess(prisma, userId, postId, options.parentId);
  const restrictions = await activeRestrictionSet(restrictionTypes); const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  const where: Prisma.CircleCommentWhereInput = { AND: [visibleComments(userId, restrictions), { postId, parentId: options.parentId ?? null }] };
  let after: Prisma.CircleCommentWhereInput = {};
  if (options.cursor) {
    const anchor = await prisma.circleComment.findFirst({ where: { AND: [where, { id: cursorId(options.cursor) }] }, select: { id: true, createdAt: true } });
    if (!anchor) throw badRequest("This comment cursor is no longer available. Refresh the list.");
    after = { OR: [{ createdAt: { gt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { gt: anchor.id } }] };
  }
  const records = await prisma.circleComment.findMany({ where: { AND: [where, after] }, include: commentInclude(userId, restrictions), orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit + 1 });
  const page = records.slice(0, limit);
  return { comments: page.map((comment) => projectComment(comment, userId, post, access, restrictions)), nextCursor: records.length > limit ? encodeCursor(page.at(-1)!.id) : null };
}
export async function createDiscussionComment(userId: string, postId: string, input: { body: string; parentId?: string }) {
  const before = await postAccess(prisma, userId, postId, true);
  if (before.post.isLocked) throw forbidden("This discussion is locked");
  if (input.parentId) await parentAccess(prisma, userId, postId, input.parentId);
  const id = randomUUID(); const body = clean(input.body, 3000);
  return executeModeratedMutation({ database: moderatedDatabase, evaluate: () => evaluateContent({ actorId: userId, surface: "CIRCLE_COMMENT", sourceId: id, content: body }), subject: { type: "CIRCLE_COMMENT", id }, evidence: { content: body },
    authorize: async (db) => { const current = await postAccess(db, userId, postId, true); if (current.post.isLocked) throw forbidden("This discussion is locked"); if (input.parentId) await parentAccess(db, userId, postId, input.parentId); },
    publish: async (db) => { await db.circleComment.create({ data: { id, postId, authorId: userId, body, sanitizedBody: body, parentId: input.parentId } }); await activity(db, userId, before.post.circleId, postId, id); await commentNotifications(db, userId, before.post, id, input.parentId); await audit(db, userId, "CIRCLE_COMMENT_CREATED", "CircleComment", id, before.post.circleId); return commentDTO(db, userId, id); },
  });
}
export async function updateDiscussionComment(userId: string, id: string, input: { body: string }) {
  const before = await commentAccess(prisma, userId, id, true);
  if (before.comment.authorId !== userId) throw forbidden("Only the author can edit this comment");
  const body = clean(input.body, 3000);
  return executeModeratedMutation({ database: moderatedDatabase, evaluate: () => evaluateContent({ actorId: userId, surface: "CIRCLE_COMMENT", sourceId: id, content: body }), subject: { type: "CIRCLE_COMMENT", id }, evidence: { content: body },
    authorize: async (db) => { const current = await commentAccess(db, userId, id, true); if (current.comment.authorId !== userId) throw forbidden("Only the author can edit this comment"); if (current.comment.updatedAt.getTime() !== before.comment.updatedAt.getTime()) throw conflict("This comment changed. Refresh before editing again."); },
    publish: async (db) => { await db.circleComment.update({ where: { id }, data: { body, sanitizedBody: body, editedAt: new Date() } }); await audit(db, userId, "CIRCLE_COMMENT_EDITED", "CircleComment", id, before.post.circleId); return commentDTO(db, userId, id); },
  });
}
export async function deleteDiscussionComment(userId: string, id: string) {
  return transact(async (db) => {
    const { comment, post, access } = await commentAccess(db, userId, id, true);
    if (comment.authorId !== userId && !access.moderator) throw forbidden("Only the author or a moderator can delete this comment");
    await db.circleComment.delete({ where: { id } }); await audit(db, userId, "CIRCLE_COMMENT_DELETED", "CircleComment", id, post.circleId);
    return { deleted: true as const, id };
  });
}
export async function setDiscussionReaction(userId: string, kind: "post" | "comment", id: string, active: boolean) {
  return transact(async (db) => {
    if (kind === "post") await postAccess(db, userId, id, true); else await commentAccess(db, userId, id, true);
    if (kind === "post") {
      if (active) await db.circlePostReaction.upsert({ where: { postId_userId: { postId: id, userId } }, create: { postId: id, userId }, update: {} });
      else await db.circlePostReaction.deleteMany({ where: { postId: id, userId } });
    } else {
      if (active) await db.circleCommentReaction.upsert({ where: { commentId_userId: { commentId: id, userId } }, create: { commentId: id, userId }, update: {} });
      else await db.circleCommentReaction.deleteMany({ where: { commentId: id, userId } });
    }
    const restrictions = await activeRestrictionSet(identityModerationSubjects, db);
    const count = kind === "post" ? await db.circlePostReaction.count({ where: { postId: id, user: visibleActor(userId, restrictions) } }) : await db.circleCommentReaction.count({ where: { commentId: id, user: visibleActor(userId, restrictions) } });
    return { count, active };
  });
}
export async function setDiscussionSaved(userId: string, id: string, saved: boolean) {
  return transact(async (db) => {
    await postAccess(db, userId, id, true);
    if (saved) await db.circlePostSave.upsert({ where: { postId_userId: { postId: id, userId } }, create: { postId: id, userId }, update: {} });
    else await db.circlePostSave.deleteMany({ where: { postId: id, userId } });
    return { saved };
  });
}
