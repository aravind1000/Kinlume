import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/config/env";
import { badRequest, notFound } from "@/lib/http/errors";
import { blockedAccountsQuerySchema } from "@/lib/validation/blocked-accounts";
import { lockPairUsers, serializablePairTransaction } from "./pair-lifecycle";

const cursorSchema = z.object({
  version: z.literal(1),
  id: z.string().min(1).max(191),
  date: z.string().datetime(),
  snapshot: z.string().datetime(),
}).strict();
type Cursor = z.infer<typeof cursorSchema>;

function signature(payload: string, userId: string) {
  return createHmac("sha256", getEnv().AUTH_SECRET)
    .update(`nexion:blocked-accounts:v1:${userId}\0${payload}`).digest();
}

function encodeCursor(value: Cursor, userId: string) {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${payload}.${signature(payload, userId).toString("base64url")}`;
}

function decodeCursor(value: string, userId: string, now: Date): Cursor {
  try {
    const parts = value.split(".");
    if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) throw new Error("encoding");
    const [payload, signed] = parts as [string, string];
    const actual = Buffer.from(signed, "base64url");
    const expected = signature(payload, userId);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || actual.toString("base64url") !== signed) throw new Error("signature");
    const decoded = Buffer.from(payload, "base64url");
    if (decoded.toString("base64url") !== payload) throw new Error("encoding");
    const cursor = cursorSchema.parse(JSON.parse(decoded.toString("utf8")));
    const age = now.getTime() - new Date(cursor.snapshot).getTime();
    if (age < -30_000 || age > 86_400_000 || new Date(cursor.date) > new Date(cursor.snapshot)) throw new Error("expired");
    return cursor;
  } catch {
    throw badRequest("This blocked accounts cursor is invalid or expired. Refresh the list.");
  }
}

export async function listBlockedAccounts(userId: string, input: { cursor?: string; limit?: number } = {}) {
  const parsed = blockedAccountsQuerySchema.safeParse(input);
  if (!parsed.success) throw badRequest("Invalid blocked accounts query");
  const { limit } = parsed.data;
  const now = new Date();
  const cursor = parsed.data.cursor ? decodeCursor(parsed.data.cursor, userId, now) : null;
  const snapshot = cursor ? new Date(cursor.snapshot) : now;
  const records = await prisma.block.findMany({
    where: {
      blockerId: userId,
      createdAt: { lte: snapshot },
      ...(cursor ? { OR: [
        { createdAt: { lt: new Date(cursor.date) } },
        { createdAt: new Date(cursor.date), id: { lt: cursor.id } },
      ] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: {
      id: true,
      createdAt: true,
      blocked: { select: {
        id: true, status: true, emailVerifiedAt: true, onboardingCompleted: true,
        discoverable: true, discoveryMode: true,
        profile: { select: { id: true, firstName: true, lastName: true } },
        preference: { select: { defaultProfileVisibility: true } },
        profilePrivacy: { where: { field: "name" }, select: { visibility: true }, take: 1 },
        initiatedBlocks: { where: { blockedId: userId }, select: { id: true }, take: 1 },
      } },
    },
  });
  const page = records.slice(0, limit);
  if (!page.length) return { blocks: [], nextCursor: null };
  const peerIds = page.map(({ blocked }) => blocked.id);
  const profileIds = page.flatMap(({ blocked }) => blocked.profile ? [blocked.profile.id] : []);
  const [anonymousPeers, restrictions] = await Promise.all([
    // An ended or blocked anonymous interaction remains anonymous. This also
    // covers legacy anonymous conversations without an introduction record.
    prisma.user.findMany({
      where: { id: { in: peerIds }, OR: [
        { anonymousIntroductionsInitiated: { some: {
          recipientId: userId,
          OR: [{ conversationId: null }, { conversation: { identityRevealedAt: null } }],
        } } },
        { anonymousIntroductionsReceived: { some: {
          initiatorId: userId,
          OR: [{ conversationId: null }, { conversation: { identityRevealedAt: null } }],
        } } },
        { conversationParticipants: { some: { conversation: {
          kind: "ANONYMOUS", identityRevealedAt: null,
          participants: { some: { userId } },
        } } } },
      ] },
      select: { id: true },
      take: limit,
    }),
    prisma.contentRestriction.findMany({
      where: { active: true, OR: [
        { subjectType: "USER", subjectId: { in: peerIds } },
        { subjectType: "PROFILE", subjectId: { in: profileIds } },
      ] },
      select: { subjectType: true, subjectId: true },
    }),
  ]);
  const anonymousIds = new Set(anonymousPeers.map(({ id }) => id));
  const restricted = new Set(restrictions.map(({ subjectType, subjectId }) => `${subjectType}:${subjectId}`));
  const blocks = page.map(({ id, createdAt, blocked }) => {
    const nameVisibility = blocked.profilePrivacy[0]?.visibility ?? blocked.preference?.defaultProfileVisibility ?? "PRIVATE";
    const visible = blocked.status === "ACTIVE" && Boolean(blocked.emailVerifiedAt) && blocked.onboardingCompleted
      && blocked.discoverable && blocked.discoveryMode === "VISIBLE"
      && Boolean(blocked.preference) && blocked.preference?.defaultProfileVisibility !== "PRIVATE" && nameVisibility === "PUBLIC"
      && blocked.initiatedBlocks.length === 0 && !anonymousIds.has(blocked.id)
      && !restricted.has(`USER:${blocked.id}`) && !restricted.has(`PROFILE:${blocked.profile?.id}`);
    const name = visible && blocked.profile ? `${blocked.profile.firstName} ${blocked.profile.lastName}`.trim() : "";
    return { id, displayName: name || "Blocked account", createdAt: createdAt.toISOString() };
  });
  const last = page.at(-1)!;
  return {
    blocks,
    nextCursor: records.length > limit ? encodeCursor({ version: 1, id: last.id, date: last.createdAt.toISOString(), snapshot: snapshot.toISOString() }, userId) : null,
  };
}

async function removeBlock(blockerId: string, target: { blockId: string } | { userId: string }) {
  return serializablePairTransaction(async (tx) => {
    const byId = "blockId" in target;
    const selector = byId ? { blockerId, id: target.blockId } : { blockerId, blockedId: target.userId };
    // A block ID is only resolved within the authenticated member's outgoing
    // blocks; foreign and missing IDs have identical behavior.
    const preliminary = byId ? await tx.block.findFirst({ where: selector, select: { blockedId: true } }) : null;
    if (byId && !preliminary) throw notFound("Blocked account");
    const blockedId = byId ? preliminary!.blockedId : target.userId;
    await lockPairUsers(tx, blockerId, blockedId);
    const block = await tx.block.findFirst({ where: selector, select: { id: true } });
    if (!block) {
      if (byId) throw notFound("Blocked account");
      return { unblocked: true as const, blockId: null };
    }
    const deleted = await tx.block.deleteMany({ where: { id: block.id, blockerId, blockedId } });
    if (deleted.count !== 1) throw notFound("Blocked account");
    await tx.auditLog.create({ data: {
      actorId: blockerId, targetUserId: blockedId, action: "USER_UNBLOCKED", entityType: "Block", entityId: block.id,
    } });
    // Removing this outgoing edge does not restore connections, conversations,
    // requests, reveal consent, or a block in the reverse direction.
    return { unblocked: true as const, blockId: block.id };
  });
}

export async function unblockAccountById(blockerId: string, blockId: string) {
  const result = await removeBlock(blockerId, { blockId });
  return { unblocked: result.unblocked, blockId: result.blockId! };
}

export async function unblockAccountByUserId(blockerId: string, userId: string) {
  await removeBlock(blockerId, { userId });
  return { unblocked: true };
}
