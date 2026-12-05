import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { badRequest, notFound } from "@/lib/http/errors";
import { SAFETY_REPORT_REASONS } from "./pair-lifecycle";

export const TYPING_SIGNAL_TTL_MS = 10_000;
const MAX_ACTIVE_SIGNALS_PER_PROJECTION = 2_000;
const safeIdentifier = /^[A-Za-z0-9_-]{1,191}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type TypingTransaction = Pick<
  Prisma.TransactionClient,
  "$queryRaw" | "block" | "conversationParticipant" | "ephemeralSignal" | "report"
>;
type TypingDatabase = Readonly<{
  $transaction: <T>(operation: (tx: TypingTransaction) => Promise<T>) => Promise<T>;
}>;

export type TypingProjection = Readonly<{
  authorized: boolean;
  highWaterSequence: bigint;
  indicators: ReadonlyArray<Readonly<{ key: string; label: string; typing: true }>>;
}>;

function runtimeDatabase(database?: TypingDatabase): TypingDatabase {
  return database ?? (prisma as unknown as TypingDatabase);
}

function assertIdentifier(value: string, label: string): void {
  if (!safeIdentifier.test(value)) throw badRequest(`Invalid ${label}`);
}

async function databaseNow(tx: Pick<TypingTransaction, "$queryRaw">): Promise<Date> {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS "now"
  `;
  if (!clock?.now || !Number.isFinite(clock.now.getTime())) throw new Error("Database clock is unavailable");
  return clock.now;
}

async function authorizedConversation(
  tx: TypingTransaction,
  userId: string,
  conversationId: string,
  now: Date,
) {
  const viewer = await tx.conversationParticipant.findFirst({
    where: {
      userId,
      conversationId,
      status: "ACTIVE",
      conversation: { status: "ACTIVE" },
    },
    select: {
      conversation: {
        select: {
          id: true,
          kind: true,
          status: true,
          anonymousExpiresAt: true,
          identityRevealedAt: true,
          connection: { select: { status: true } },
          anonymousIntroduction: { select: { status: true } },
          participants: {
            select: {
              userId: true,
              status: true,
              anonymousLabel: true,
              user: {
                select: {
                  status: true,
                  emailVerifiedAt: true,
                  adultEligibilityConfirmedAt: true,
                  onboardingCompleted: true,
                  profile: { select: { firstName: true } },
                },
              },
            },
          },
          circle: {
            select: {
              creatorId: true,
              members: { where: { userId, status: "ACTIVE" }, select: { id: true } },
            },
          },
          event: {
            select: {
              organizerId: true,
              attendees: {
                where: { userId, status: { in: ["RSVP", "WAITLISTED", "ATTENDING"] } },
                select: { id: true },
              },
            },
          },
          constellation: {
            select: {
              creatorId: true,
              status: true,
              members: { where: { userId, status: "ACCEPTED" }, select: { id: true } },
            },
          },
        },
      },
    },
  });
  if (!viewer || viewer.conversation.status !== "ACTIVE") return null;
  const conversation = viewer.conversation;
  const eligibleParticipant = (participant: (typeof conversation.participants)[number]) => (
    participant.status === "ACTIVE"
    && participant.user.status === "ACTIVE"
    && participant.user.emailVerifiedAt !== null
    && participant.user.adultEligibilityConfirmedAt !== null
    && participant.user.onboardingCompleted
  );
  const viewerParticipant = conversation.participants.find(({ userId: participantId }) => participantId === userId);
  if (!viewerParticipant || !eligibleParticipant(viewerParticipant)) return null;
  if (conversation.kind === "DIRECT" && conversation.connection?.status !== "ACTIVE") return null;
  if (conversation.kind === "ANONYMOUS") {
    if (!conversation.anonymousIntroduction
      || !["ACCEPTED", "REVEALED"].includes(conversation.anonymousIntroduction.status)
      || (conversation.anonymousExpiresAt && conversation.anonymousExpiresAt <= now)
      || conversation.participants.length !== 2
      || conversation.participants.some((participant) => !eligibleParticipant(participant))) return null;
  }
  if (conversation.circle && conversation.circle.creatorId !== userId && conversation.circle.members.length === 0) return null;
  if (conversation.event && conversation.event.organizerId !== userId && conversation.event.attendees.length === 0) return null;
  if (conversation.constellation && (
    conversation.constellation.status !== "ACTIVE"
    || (conversation.constellation.creatorId !== userId && conversation.constellation.members.length === 0)
  )) return null;

  const peerIds = conversation.participants
    .filter(({ userId: participantId, status }) => participantId !== userId && status === "ACTIVE")
    .map(({ userId: participantId }) => participantId);
  if (peerIds.length === 0) return null;
  const [blocked, unsafe] = await Promise.all([
    tx.block.count({
      where: { OR: [
        { blockerId: userId, blockedId: { in: peerIds } },
        { blockedId: userId, blockerId: { in: peerIds } },
      ] },
    }),
    tx.report.count({
      where: {
        status: { in: ["OPEN", "REVIEWING"] },
        reason: { in: [...SAFETY_REPORT_REASONS] },
        OR: [
          { reporterId: userId, reportedUserId: { in: peerIds } },
          { reportedUserId: userId, reporterId: { in: peerIds } },
        ],
      },
    }),
  ]);
  return blocked || unsafe ? null : conversation;
}

export async function setTypingSignal(
  userId: string,
  conversationId: string,
  input: Readonly<{ typing: boolean; clientInstanceKey: string }>,
  database?: TypingDatabase,
) {
  assertIdentifier(userId, "typing actor");
  assertIdentifier(conversationId, "conversation identifier");
  if (!uuid.test(input.clientInstanceKey)) throw badRequest("Invalid typing client instance");

  return runtimeDatabase(database).$transaction(async (tx) => {
    const now = await databaseNow(tx);
    const conversation = await authorizedConversation(tx, userId, conversationId, now);
    if (!conversation) throw notFound("Conversation");
    const expiresAt = new Date(now.getTime() + TYPING_SIGNAL_TTL_MS);
    await tx.ephemeralSignal.create({
      data: {
        conversationId,
        actorId: userId,
        clientInstanceKey: input.clientInstanceKey,
        typing: input.typing,
        createdAt: now,
        expiresAt,
      },
    });
    const actor = conversation.participants.find(({ userId: participantId }) => participantId === userId);
    const anonymousHidden = conversation.kind === "ANONYMOUS" && !conversation.identityRevealedAt;
    return {
      conversationId,
      ...(anonymousHidden ? { anonymousLabel: actor?.anonymousLabel ?? "Anonymous" } : { userId }),
      typing: input.typing,
      occurredAt: now.toISOString(),
      expiresInSeconds: 10 as const,
    };
  });
}

export async function readTypingProjection(
  viewerId: string,
  conversationId: string,
  database?: TypingDatabase,
): Promise<TypingProjection> {
  assertIdentifier(viewerId, "typing viewer");
  assertIdentifier(conversationId, "conversation identifier");
  return runtimeDatabase(database).$transaction(async (tx) => {
    const now = await databaseNow(tx);
    const conversation = await authorizedConversation(tx, viewerId, conversationId, now);
    if (!conversation) return { authorized: false, highWaterSequence: 0n, indicators: [] };

    const signals = await tx.ephemeralSignal.findMany({
      where: { conversationId, expiresAt: { gt: now } },
      orderBy: { sequence: "asc" },
      take: MAX_ACTIVE_SIGNALS_PER_PROJECTION + 1,
      select: { sequence: true, actorId: true, clientInstanceKey: true, typing: true },
    });
    if (signals.length > MAX_ACTIVE_SIGNALS_PER_PROJECTION) {
      return { authorized: true, highWaterSequence: signals.at(-1)?.sequence ?? 0n, indicators: [] };
    }

    const latestByTab = new Map<string, (typeof signals)[number]>();
    for (const signal of signals) latestByTab.set(`${signal.actorId}\u0000${signal.clientInstanceKey}`, signal);
    const typingActors = new Set(
      [...latestByTab.values()].filter(({ typing }) => typing).map(({ actorId }) => actorId),
    );
    typingActors.delete(viewerId);
    const anonymousHidden = conversation.kind === "ANONYMOUS" && !conversation.identityRevealedAt;
    const participantById = new Map(conversation.participants.map((participant) => [participant.userId, participant]));
    const indicators = [...typingActors].sort().flatMap((actorId) => {
      const participant = participantById.get(actorId);
      if (!participant
        || participant.status !== "ACTIVE"
        || participant.user.status !== "ACTIVE"
        || participant.user.emailVerifiedAt === null
        || participant.user.adultEligibilityConfirmedAt === null
        || !participant.user.onboardingCompleted) return [];
      const label = anonymousHidden
        ? participant.anonymousLabel ?? "Anonymous"
        : participant.user.profile?.firstName ?? "Connection";
      return [{ key: anonymousHidden ? `anonymous:${label}` : actorId, label, typing: true as const }];
    });
    return {
      authorized: true,
      highWaterSequence: signals.at(-1)?.sequence ?? 0n,
      indicators,
    };
  });
}
