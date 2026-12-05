import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { uniqueSlug } from "@/lib/text/slug";
import { journeyCreateSchema, journeyDirectorySchema, journeyHistorySchema, journeyPostSchema, journeyUpdateSchema, type JourneyCreateInput, type JourneyDirectoryInput, type JourneyHistoryInput, type JourneyPostInput, type JourneyUpdateInput } from "@/lib/validation/social";
import { publicActorWhere } from "./user-eligibility";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { evaluateContent } from "./moderation-policy";
import { activeRestrictionSet, assertModeratedSubjectVisible, identityModerationSubjects, projectModeratedIdentity, type ActiveRestrictionSet } from "./moderation-projection-service";

type Database = Prisma.TransactionClient;
const restrictionTypes = ["JOURNEY", "JOURNEY_POST", ...identityModerationSubjects] as const;
const cursorSchema = z.object({ version: z.literal(1), id: z.string().min(1).max(200), date: z.string().datetime(), snapshot: z.string().datetime(), scope: z.string().length(64) }).strict();
type Cursor = z.infer<typeof cursorSchema>;

function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw badRequest("Journey input is invalid");
  return result.data;
}
async function transact<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); }
    catch (error) { if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") || attempt === 2) throw error; }
  }
  throw new Error("Journey transaction exhausted");
}
async function lockJourney(db: Database, id: string) { await db.$queryRaw(Prisma.sql`SELECT "id" FROM "Journey" WHERE "id" = ${id} FOR UPDATE`); }
async function authorizeViewer(db: Database, userId: string) {
  await assertModeratedSubjectVisible("USER", userId, db);
  if (!await db.user.findFirst({ where: { id: userId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true }, select: { id: true } })) throw notFound("Member");
}
function connectedUserWhere(userId: string): Prisma.UserWhereInput {
  return { OR: [{ connectionsAsA: { some: { userBId: userId, status: "ACTIVE" } } }, { connectionsAsB: { some: { userAId: userId, status: "ACTIVE" } } }] };
}
function eligibleActor(userId: string, restrictions: ActiveRestrictionSet): Prisma.UserWhereInput {
  return { ...publicActorWhere(userId), id: { notIn: [...restrictions.ids("USER")] } };
}
function visibleJourneyWhere(userId: string, restrictions: ActiveRestrictionSet): Prisma.JourneyWhereInput {
  return {
    id: { notIn: [...restrictions.ids("JOURNEY")] }, status: { not: "ARCHIVED" }, user: eligibleActor(userId, restrictions),
    OR: [{ userId }, { visibility: "PUBLIC" }, { visibility: "CONNECTIONS_ONLY", user: connectedUserWhere(userId) }],
  };
}
function visiblePostWhere(userId: string, restrictions: ActiveRestrictionSet): Prisma.JourneyPostWhereInput {
  return { id: { notIn: [...restrictions.ids("JOURNEY_POST")] }, author: eligibleActor(userId, restrictions) };
}
function userSelect(userId: string) {
  return { id: true, profile: true, preference: true, profilePrivacy: true,
    connectionsAsA: { where: { userBId: userId, status: "ACTIVE" }, select: { id: true } },
    connectionsAsB: { where: { userAId: userId, status: "ACTIVE" }, select: { id: true } },
  } satisfies Prisma.UserSelect;
}
function journeyInclude(userId: string, restrictions: ActiveRestrictionSet, posts: number) {
  return {
    user: { select: userSelect(userId) },
    posts: { where: visiblePostWhere(userId, restrictions), orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }], take: posts },
    followers: { where: { userId }, select: { userId: true } },
    _count: { select: { followers: { where: { user: eligibleActor(userId, restrictions) } }, posts: { where: visiblePostWhere(userId, restrictions) } } },
  } satisfies Prisma.JourneyInclude;
}
type JourneyRecord = Prisma.JourneyGetPayload<{ include: ReturnType<typeof journeyInclude> }>;
function postDTO(post: { id: string; journeyId: string; authorId: string; sanitizedBody: string; progress: number | null; createdAt: Date; updatedAt: Date }) {
  return { id: post.id, journeyId: post.journeyId, authorId: post.authorId, sanitizedBody: post.sanitizedBody, progress: post.progress, createdAt: post.createdAt, updatedAt: post.updatedAt };
}
function journeyDTO(journey: JourneyRecord, userId: string, restrictions: ActiveRestrictionSet) {
  const raw = projectModeratedIdentity(journey.user, restrictions);
  const connected = raw.connectionsAsA.length > 0 || raw.connectionsAsB.length > 0;
  const rules = new Map(raw.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const visible = (field: string) => {
    const value = rules.get(field) ?? raw.preference?.defaultProfileVisibility ?? "MATCHING_ONLY";
    return raw.id === userId || value === "PUBLIC" || (connected && value === "CONNECTIONS_ONLY");
  };
  return { ...journey, isOwner: journey.userId === userId, posts: journey.posts.map(postDTO), user: { id: raw.id, profile: {
    firstName: visible("name") ? raw.profile?.firstName ?? null : null,
    lastName: visible("name") ? raw.profile?.lastName ?? null : null,
    headline: visible("headline") ? raw.profile?.headline ?? null : null,
    avatarUrl: visible("avatarUrl") ? raw.profile?.avatarUrl ?? null : null,
  } } };
}
async function access(db: Database, userId: string, id: string, owner = false) {
  await authorizeViewer(db, userId);
  const restrictions = await activeRestrictionSet(restrictionTypes, db);
  const journey = await db.journey.findFirst({ where: { AND: [{ id }, visibleJourneyWhere(userId, restrictions)] } });
  if (!journey) throw notFound("Journey");
  if (owner && journey.userId !== userId) throw forbidden("Only the Journey owner can make this change");
  return { journey, restrictions };
}
function scope(values: unknown[]) { return createHash("sha256").update(JSON.stringify(values)).digest("hex"); }
function signature(payload: string) { return createHmac("sha256", getEnv().AUTH_SECRET).update(`nexion:journeys:v1:${payload}`).digest(); }
function encodeCursor(value: Cursor) {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${payload}.${signature(payload).toString("base64url")}`;
}
function decodeCursor(value: string, expectedScope: string, now: Date): Cursor {
  try {
    const parts = value.split(".");
    if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) throw new Error("encoding");
    const [payload, signed] = parts as [string, string];
    const actual = Buffer.from(signed, "base64url"); const expected = signature(payload);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || actual.toString("base64url") !== signed) throw new Error("signature");
    const cursor = cursorSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    const age = now.getTime() - new Date(cursor.snapshot).getTime();
    if (cursor.scope !== expectedScope || age < -30_000 || age > 86_400_000) throw new Error("scope");
    return cursor;
  } catch { throw badRequest("This Journey cursor is invalid or expired. Refresh the list."); }
}
function pageBoundary(cursor: Cursor | null, snapshot: Date) {
  return { createdAt: { lte: snapshot }, ...(cursor ? { OR: [{ createdAt: { lt: new Date(cursor.date) } }, { createdAt: new Date(cursor.date), id: { lt: cursor.id } }] } : {}) };
}
function nextCursor(rows: { id: string; createdAt: Date }[], limit: number, cursorScope: string, snapshot: Date) {
  const last = rows[limit - 1];
  return rows.length > limit && last ? encodeCursor({ version: 1, id: last.id, date: last.createdAt.toISOString(), snapshot: snapshot.toISOString(), scope: cursorScope }) : null;
}
async function audit(db: Database, userId: string, action: string, id: string, postId?: string) {
  await db.auditLog.create({ data: { actorId: userId, action, entityType: postId ? "JourneyPost" : "Journey", entityId: postId ?? id, metadata: { journeyId: id } } });
}

export async function listJourneyPage(userId: string, input: Partial<JourneyDirectoryInput> = {}) {
  const options = parse(journeyDirectorySchema, input);
  await authorizeViewer(prisma, userId);
  const cursorScope = scope(["directory", userId, options.q || null, options.type ?? null, options.view, options.status]);
  const now = new Date(); const cursor = options.cursor ? decodeCursor(options.cursor, cursorScope, now) : null;
  const snapshot = cursor ? new Date(cursor.snapshot) : now;
  const restrictions = await activeRestrictionSet(restrictionTypes);
  const where: Prisma.JourneyWhereInput = { AND: [visibleJourneyWhere(userId, restrictions), pageBoundary(cursor, snapshot), ...(options.q ? [{ OR: [{ title: { contains: options.q, mode: "insensitive" as const } }, { description: { contains: options.q, mode: "insensitive" as const } }] }] : [])],
    ...(options.view === "mine" ? { userId } : {}),
    ...(options.view === "following" ? { followers: { some: { userId } } } : {}),
    ...(options.type ? { type: options.type } : {}),
    ...(options.status === "active" ? { status: "ACTIVE", completedAt: null } : {}),
    ...(options.status === "completed" ? { OR: [{ status: "COMPLETED" }, { completedAt: { not: null } }] } : {}),
  };
  const rows = await prisma.journey.findMany({ where, include: journeyInclude(userId, restrictions, 3), orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: options.limit + 1 });
  return { journeys: rows.slice(0, options.limit).map((row) => journeyDTO(row, userId, restrictions)), nextCursor: nextCursor(rows, options.limit, cursorScope, snapshot) };
}
export async function listJourneys(userId: string, limit: number) { return (await listJourneyPage(userId, { limit })).journeys; }

async function detail(db: Database, userId: string, id: string) {
  const { restrictions } = await access(db, userId, id);
  const row = await db.journey.findFirst({ where: { AND: [{ id }, visibleJourneyWhere(userId, restrictions)] }, include: journeyInclude(userId, restrictions, 21) });
  if (!row) throw notFound("Journey");
  const snapshot = new Date();
  return { ...journeyDTO({ ...row, posts: row.posts.slice(0, 20) }, userId, restrictions), postsNextCursor: nextCursor(row.posts, 20, scope(["history", userId, id]), snapshot) };
}
export async function getJourney(userId: string, id: string) { return detail(prisma, userId, id); }
export async function listJourneyPosts(userId: string, id: string, input: Partial<JourneyHistoryInput> = {}) {
  const options = parse(journeyHistorySchema, input);
  const { restrictions } = await access(prisma, userId, id);
  const cursorScope = scope(["history", userId, id]); const now = new Date();
  const cursor = options.cursor ? decodeCursor(options.cursor, cursorScope, now) : null;
  const snapshot = cursor ? new Date(cursor.snapshot) : now;
  const posts = await prisma.journeyPost.findMany({ where: { journeyId: id, journey: visibleJourneyWhere(userId, restrictions), AND: [visiblePostWhere(userId, restrictions), pageBoundary(cursor, snapshot)] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: options.limit + 1 });
  return { posts: posts.slice(0, options.limit).map(postDTO), nextCursor: nextCursor(posts, options.limit, cursorScope, snapshot) };
}

export async function createJourney(userId: string, raw: JourneyCreateInput) {
  const input = parse(journeyCreateSchema, raw); await authorizeViewer(prisma, userId);
  const id = randomUUID(); const content = `${input.title}\n${input.description}`;
  return executeModeratedMutation({ database: { $transaction: transact }, evaluate: () => evaluateContent({ actorId: userId, surface: "JOURNEY", sourceId: id, content }), subject: { type: "JOURNEY", id }, evidence: { content },
    authorize: (db) => authorizeViewer(db, userId),
    publish: async (db) => { await db.journey.create({ data: { ...input, id, userId, slug: uniqueSlug(input.title, "journey") } }); await audit(db, userId, "JOURNEY_CREATED", id); return detail(db, userId, id); },
  });
}
export async function updateJourney(userId: string, id: string, raw: JourneyUpdateInput) {
  const input = parse(journeyUpdateSchema, raw); const before = await access(prisma, userId, id, true);
  const contentEdit = input.title !== undefined || input.description !== undefined;
  const content = `${input.title ?? before.journey.title}\n${input.description ?? before.journey.description}`;
  const authorize = async (db: Database) => { await lockJourney(db, id); const current = await access(db, userId, id, true); if (current.journey.updatedAt.getTime() !== before.journey.updatedAt.getTime()) throw conflict("This Journey changed. Refresh before editing again."); };
  const publish = async (db: Database) => {
    const { completed, ...metadata } = input;
    await db.journey.update({ where: { id }, data: { ...metadata, ...(completed === undefined ? {} : { status: completed ? "COMPLETED" : "ACTIVE", completedAt: completed ? before.journey.completedAt ?? new Date() : null }) } });
    await audit(db, userId, completed === undefined ? "JOURNEY_UPDATED" : completed ? "JOURNEY_COMPLETED" : "JOURNEY_REOPENED", id);
    return detail(db, userId, id);
  };
  if (!contentEdit) return transact(async (db) => { await authorize(db); return publish(db); });
  return executeModeratedMutation({ database: { $transaction: transact }, evaluate: () => evaluateContent({ actorId: userId, surface: "JOURNEY", sourceId: id, content }), subject: { type: "JOURNEY", id }, evidence: { content }, authorize, publish });
}
export async function addJourneyPost(userId: string, id: string, body: string, progress?: number | null) {
  const input = parse(journeyPostSchema, { body, progress }); const before = await access(prisma, userId, id, true);
  if (before.journey.status !== "ACTIVE" || before.journey.completedAt) throw conflict("Reopen this Journey before adding progress");
  const postId = randomUUID();
  return executeModeratedMutation({ database: { $transaction: transact }, evaluate: () => evaluateContent({ actorId: userId, surface: "JOURNEY_POST", sourceId: postId, content: input.body }), subject: { type: "JOURNEY_POST", id: postId }, evidence: { content: input.body },
    authorize: async (db) => { await lockJourney(db, id); const current = await access(db, userId, id, true); if (current.journey.status !== "ACTIVE" || current.journey.completedAt) throw conflict("Reopen this Journey before adding progress"); },
    publish: async (db) => { const post = await db.journeyPost.create({ data: { id: postId, journeyId: id, authorId: userId, body: input.body, sanitizedBody: input.body, progress: input.progress } }); await db.journey.update({ where: { id }, data: { updatedAt: new Date() } }); await audit(db, userId, "JOURNEY_POST_CREATED", id, postId); return postDTO(post); },
  });
}
async function ownedPost(db: Database, userId: string, id: string, postId: string) {
  const { restrictions } = await access(db, userId, id, true);
  const post = await db.journeyPost.findFirst({ where: { journeyId: id, authorId: userId, AND: [{ id: postId }, visiblePostWhere(userId, restrictions)] } });
  if (!post) throw notFound("Journey update");
  return post;
}
export async function updateJourneyPost(userId: string, id: string, postId: string, raw: JourneyPostInput) {
  const input = parse(journeyPostSchema, raw); const before = await ownedPost(prisma, userId, id, postId);
  return executeModeratedMutation({ database: { $transaction: transact }, evaluate: () => evaluateContent({ actorId: userId, surface: "JOURNEY_POST", sourceId: postId, content: input.body }), subject: { type: "JOURNEY_POST", id: postId }, evidence: { content: input.body },
    authorize: async (db) => { await lockJourney(db, id); const post = await ownedPost(db, userId, id, postId); if (post.updatedAt.getTime() !== before.updatedAt.getTime()) throw conflict("This progress update changed. Refresh before editing again."); },
    publish: async (db) => { const post = await db.journeyPost.update({ where: { id: postId }, data: { body: input.body, sanitizedBody: input.body, ...(input.progress !== undefined ? { progress: input.progress } : {}) } }); await db.journey.update({ where: { id }, data: { updatedAt: new Date() } }); await audit(db, userId, "JOURNEY_POST_UPDATED", id, postId); return postDTO(post); },
  });
}
export async function deleteJourneyPost(userId: string, id: string, postId: string) {
  return transact(async (db) => { await lockJourney(db, id); await ownedPost(db, userId, id, postId); await db.journeyPost.delete({ where: { id: postId } }); await db.journey.update({ where: { id }, data: { updatedAt: new Date() } }); await audit(db, userId, "JOURNEY_POST_DELETED", id, postId); return { deleted: true as const, id: postId }; });
}
export async function followJourney(userId: string, id: string) {
  return transact(async (db) => { await lockJourney(db, id); const { journey } = await access(db, userId, id); if (journey.userId === userId) throw badRequest("You do not need to follow your own Journey"); return db.journeyFollower.upsert({ where: { journeyId_userId: { journeyId: id, userId } }, create: { journeyId: id, userId }, update: {} }); });
}
export async function unfollowJourney(userId: string, id: string) {
  // Removing one's own follow never requires continued access to the target.
  return transact(async (db) => { await authorizeViewer(db, userId); await db.journeyFollower.deleteMany({ where: { journeyId: id, userId } }); return { following: false as const }; });
}
