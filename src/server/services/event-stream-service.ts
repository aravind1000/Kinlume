import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { notFound, unauthenticated } from "@/lib/http/errors";
import { CURRENT_LEGAL_DOCUMENTS, hasCurrentLegalDocumentIdentity } from "@/lib/legal";
import { SAFETY_REPORT_REASONS } from "./pair-lifecycle";
import { createEventStreamCursor, readEventStreamCursor } from "./event-stream-cursor";
import { acquireStreamLease, releaseStreamLease, renewStreamLease } from "./stream-lease";
import { projectEngagementInvalidation } from "./engagement-projection-registry";
import { readTypingProjection, type TypingProjection } from "./typing-signal-service";
import { isMessageInHistory } from "./conversation-history";
import { publicActorWhere } from "./user-eligibility";
import {
  activeRestrictionSet,
  moderationExcludedUserIds,
  moderationSubjectForSource,
} from "./moderation-projection-service";

export const EVENT_STREAM_SCOPE = "engagement:v1";
export const EVENT_STREAM_POLL_MS = 1_000;
export const EVENT_STREAM_HEARTBEAT_MS = 15_000;
export const EVENT_STREAM_MAX_DURATION_MS = 55_000;
export const EVENT_STREAM_LEASE_TTL_MS = 30_000;
export const EVENT_STREAM_BATCH_SIZE = 100;
export const EVENT_STREAM_MAX_PAGES_PER_POLL = 5;
export const EVENT_STREAM_CURSOR_TTL_MS = 24 * 60 * 60_000;

export type EventStreamRow = Readonly<{
  sequence: bigint;
  id: string;
  eventType: string;
  sourceType: string;
  sourceId: string;
  actorId: string | null;
  payload: unknown;
  occurredAt: Date;
}>;

export type EventStreamFrame = Readonly<{
  event: string;
  data: string;
  id?: string;
}>;

export type EventStreamDependencies = Readonly<{
  now: () => Promise<Date>;
  highWater: () => Promise<bigint>;
  deletedThrough: (userId: string) => Promise<bigint>;
  hasActiveAccess: (input: { userId: string; sessionId: string; now: Date }) => Promise<boolean>;
  fetchEvents: (input: { userId: string; after: bigint; take: number }) => Promise<EventStreamRow[]>;
  authorizeEvents: (userId: string, rows: readonly EventStreamRow[]) => Promise<ReadonlySet<string>>;
  acquireLease: (input: EventStreamLeaseInput) => Promise<unknown>;
  renewLease: (input: EventStreamLeaseOwnership & { ttlMs: number }) => Promise<boolean>;
  releaseLease: (input: EventStreamLeaseOwnership) => Promise<void>;
  createCursor: (input: {
    userId: string;
    scope: string;
    sequence: bigint;
    issuedAt: Date;
    expiresAt: Date;
  }) => Promise<string>;
  readCursor: (token: string, input: {
    userId: string;
    scope: string;
    now: Date;
    highWaterSequence: bigint;
  }) => Promise<{ sequence: bigint }>;
  readTypingProjection?: (userId: string, conversationId: string) => Promise<TypingProjection>;
}>;

type EventStreamLeaseOwnership = Readonly<{
  connectionId: string;
  userId: string;
  sessionId: string;
}>;

type EventStreamLeaseInput = EventStreamLeaseOwnership & Readonly<{
  ipKey: string;
  scope: string;
  ttlMs: number;
  maxPerUser: number;
  maxPerIp: number;
}>;

type OpenEventStreamInput = EventStreamLeaseOwnership & Readonly<{
  ipKey: string;
  scope: string;
  cursorToken?: string;
  conversationId?: string;
}>;

export type EventStreamConnection = Readonly<{
  initialFrames: readonly EventStreamFrame[];
  poll: () => Promise<readonly EventStreamFrame[]>;
  close: () => Promise<void>;
  currentSequence: () => bigint;
}>;

const EVENT_STREAM_EVENT_NAME = /^[a-z][a-z0-9.-]{0,63}$/;
const EVENT_STREAM_MAX_ID_LENGTH = 2_048;
const EVENT_STREAM_MAX_DATA_BYTES = 64 * 1_024;
const eventStreamEncoder = new TextEncoder();

/**
 * Serialize one deliberately small, single-line SSE frame. Keeping every field
 * on one line makes it impossible for database or provider content to inject
 * an additional event into the stream.
 */
export function encodeEventStreamFrame(frame: EventStreamFrame): Uint8Array {
  if (!EVENT_STREAM_EVENT_NAME.test(frame.event)) {
    throw new TypeError("Invalid event stream event name");
  }
  if (frame.id !== undefined && (
    frame.id.length === 0
    || frame.id.length > EVENT_STREAM_MAX_ID_LENGTH
    || /[\r\n\u0000]/u.test(frame.id)
  )) {
    throw new TypeError("Invalid event stream event identifier");
  }
  if (/[\r\n\u0000]/u.test(frame.data)) {
    throw new TypeError("Invalid event stream event data");
  }
  const encodedData = eventStreamEncoder.encode(frame.data);
  if (encodedData.byteLength > EVENT_STREAM_MAX_DATA_BYTES) {
    throw new TypeError("Event stream event data is too large");
  }
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(frame.data) as unknown;
  } catch {
    throw new TypeError("Event stream event data must be JSON");
  }
  if (!parsedData || typeof parsedData !== "object" || Array.isArray(parsedData)) {
    throw new TypeError("Event stream event data must be a JSON object");
  }
  const idLine = frame.id === undefined ? "" : `id: ${frame.id}\n`;
  return eventStreamEncoder.encode(`event: ${frame.event}\n${idLine}data: ${frame.data}\n\n`);
}

export type EventStreamScheduler = Readonly<{
  schedule: (callback: () => void, delayMs: number) => unknown;
  cancel: (handle: unknown) => void;
}>;

export type EventStreamTerminalOutcome = "expected_close" | "abort" | "cancel" | "error";

const defaultEventStreamScheduler: EventStreamScheduler = {
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createEventStreamHttpResponse(input: Readonly<{
  connection: EventStreamConnection;
  signal: AbortSignal;
  scheduler?: EventStreamScheduler;
  onTerminal?: (result: Readonly<{ outcome: EventStreamTerminalOutcome; durationMs: number }>) => void;
}>): Response {
  const scheduler = input.scheduler ?? defaultEventStreamScheduler;
  const transportOpenedAt = performance.now();
  let stopped = false;
  let stopPromise: Promise<void> | null = null;
  let timerHandle: unknown;
  let hasTimer = false;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;

  const removeAbortListener = (): void => input.signal.removeEventListener("abort", handleAbort);

  const stop = (outcome: EventStreamTerminalOutcome, closeController: boolean): Promise<void> => {
    if (!stopPromise) {
      stopped = true;
      if (hasTimer) {
        scheduler.cancel(timerHandle);
        hasTimer = false;
      }
      removeAbortListener();
      stopPromise = input.connection.close().then(() => {
        input.onTerminal?.({
          outcome,
          durationMs: Math.max(0, Math.round(performance.now() - transportOpenedAt)),
        });
      }, () => {
        input.onTerminal?.({
          outcome: "error",
          durationMs: Math.max(0, Math.round(performance.now() - transportOpenedAt)),
        });
      }).then(() => {
        if (closeController && controller) {
          try {
            controller.close();
          } catch {
            // A browser cancellation can close the controller before cleanup.
          }
        }
      });
    }
    return stopPromise;
  };

  const pump = async (): Promise<void> => {
    if (stopped || !controller) return;
    try {
      const frames = await input.connection.poll();
      if (stopped || !controller) return;
      for (const frame of frames) controller.enqueue(encodeEventStreamFrame(frame));
      if (frames.some(({ event }) => event === "close")) {
        await stop("expected_close", true);
        return;
      }
      timerHandle = scheduler.schedule(() => { void pump(); }, EVENT_STREAM_POLL_MS);
      hasTimer = true;
    } catch {
      await stop("error", true);
    }
  };

  function handleAbort(): void {
    void stop("abort", true);
  }

  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      input.signal.addEventListener("abort", handleAbort, { once: true });
      if (input.signal.aborted) {
        handleAbort();
        return;
      }
      try {
        for (const frame of input.connection.initialFrames) {
          streamController.enqueue(encodeEventStreamFrame(frame));
        }
      } catch (error) {
        streamController.error(error);
        void stop("error", false);
        return;
      }
      timerHandle = scheduler.schedule(() => { void pump(); }, EVENT_STREAM_POLL_MS);
      hasTimer = true;
    },
    cancel() {
      return stop("cancel", false);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-cache, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

async function opaqueCursor(
  dependencies: EventStreamDependencies,
  input: Pick<OpenEventStreamInput, "userId" | "scope">,
  sequence: bigint,
  issuedAt: Date,
): Promise<string> {
  return dependencies.createCursor({
    userId: input.userId,
    scope: input.scope,
    sequence,
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + EVENT_STREAM_CURSOR_TTL_MS),
  });
}

export async function openEventStreamConnection(
  input: OpenEventStreamInput,
  dependencies: EventStreamDependencies,
): Promise<EventStreamConnection> {
  const openedAt = await dependencies.now();
  const [highWater, active] = await Promise.all([
    dependencies.highWater(),
    dependencies.hasActiveAccess({ userId: input.userId, sessionId: input.sessionId, now: openedAt }),
  ]);
  if (!active) throw unauthenticated();

  let sequence: bigint;
  let resetReason: "INITIAL" | "RETENTION" | null = null;
  if (!input.cursorToken) {
    sequence = highWater;
    resetReason = "INITIAL";
  } else {
    const cursor = await dependencies.readCursor(input.cursorToken, {
      userId: input.userId,
      scope: input.scope,
      now: openedAt,
      highWaterSequence: highWater,
    });
    const deletedThrough = await dependencies.deletedThrough(input.userId);
    if (cursor.sequence < deletedThrough) {
      sequence = highWater;
      resetReason = "RETENTION";
    } else {
      sequence = cursor.sequence;
    }
  }

  const initialFrames: EventStreamFrame[] = [];
  if (resetReason) {
    const { recordOperationSignal } = await import("@/lib/observability");
    recordOperationSignal("stream.lifecycle", { action: "reset", outcome: "success" });
    initialFrames.push({
      event: "reset",
      id: await opaqueCursor(dependencies, input, sequence, openedAt),
      data: JSON.stringify({ reason: resetReason }),
    });
  }

  let typingScopeAuthorized = true;
  let typingIndicators = new Map<string, { label: string; typing: true }>();
  if (input.conversationId) {
    if (!dependencies.readTypingProjection) throw new Error("Typing projection is unavailable");
    const projection = await dependencies.readTypingProjection(input.userId, input.conversationId);
    if (!projection.authorized) throw notFound("Conversation");
    typingIndicators = new Map(projection.indicators.map(({ key, label, typing }) => [key, { label, typing }]));
    for (const { label, typing } of projection.indicators) {
      initialFrames.push({ event: "typing.changed", data: JSON.stringify({ label, typing }) });
    }
  }

  await dependencies.acquireLease({
    connectionId: input.connectionId,
    userId: input.userId,
    sessionId: input.sessionId,
    ipKey: input.ipKey,
    scope: input.scope,
    ttlMs: EVENT_STREAM_LEASE_TTL_MS,
    maxPerUser: 3,
    maxPerIp: 12,
  });

  let closed = false;
  let released: Promise<void> | null = null;
  let lastHeartbeatAt = openedAt;

  async function releaseOnce(): Promise<void> {
    if (!released) {
      released = dependencies.releaseLease({
        connectionId: input.connectionId,
        userId: input.userId,
        sessionId: input.sessionId,
      }).catch(() => undefined);
    }
    await released;
  }

  async function closeFrame(now: Date): Promise<readonly EventStreamFrame[]> {
    if (closed) return [];
    closed = true;
    const id = await opaqueCursor(dependencies, input, sequence, now);
    await releaseOnce();
    return [{ event: "close", id, data: "{}" }];
  }

  async function poll(): Promise<readonly EventStreamFrame[]> {
    if (closed) return [];
    const now = await dependencies.now();
    const activeAccess = await dependencies.hasActiveAccess({
      userId: input.userId,
      sessionId: input.sessionId,
      now,
    });
    if (!activeAccess) return closeFrame(now);
    const renewed = await dependencies.renewLease({
      connectionId: input.connectionId,
      userId: input.userId,
      sessionId: input.sessionId,
      ttlMs: EVENT_STREAM_LEASE_TTL_MS,
    });
    if (!renewed || now.getTime() - openedAt.getTime() >= EVENT_STREAM_MAX_DURATION_MS) {
      return closeFrame(now);
    }

    const frames: EventStreamFrame[] = [];
    let lastProjectedSequence = sequence;
    let scanned = false;
    for (let page = 0; page < EVENT_STREAM_MAX_PAGES_PER_POLL; page += 1) {
      const rows = await dependencies.fetchEvents({
        userId: input.userId,
        after: sequence,
        take: EVENT_STREAM_BATCH_SIZE,
      });
      if (rows.length === 0) break;
      const authorized = await dependencies.authorizeEvents(input.userId, rows);
      for (const record of rows) {
        if (record.sequence <= sequence) continue;
        scanned = true;
        sequence = record.sequence;
        const projected = projectEngagementInvalidation(record, authorized.has(record.id));
        if (!projected) continue;
        frames.push({
          event: projected.type,
          id: await opaqueCursor(dependencies, input, sequence, now),
          data: JSON.stringify({ id: projected.id }),
        });
        lastProjectedSequence = sequence;
      }
      if (rows.length < EVENT_STREAM_BATCH_SIZE) break;
    }

    if (scanned && sequence > lastProjectedSequence) {
      frames.push({
        event: "cursor",
        id: await opaqueCursor(dependencies, input, sequence, now),
        data: "{}",
      });
    }
    if (input.conversationId && dependencies.readTypingProjection) {
      const projection = await dependencies.readTypingProjection(input.userId, input.conversationId);
      if (!projection.authorized) {
        if (typingScopeAuthorized) frames.push({ event: "typing.changed", data: "{\"typing\":false}" });
        typingScopeAuthorized = false;
        typingIndicators = new Map();
      } else {
        typingScopeAuthorized = true;
        const current = new Map(projection.indicators.map(({ key, label, typing }) => [key, { label, typing }]));
        for (const [key, previous] of typingIndicators) {
          if (!current.has(key)) {
            frames.push({ event: "typing.changed", data: JSON.stringify({ label: previous.label, typing: false }) });
          }
        }
        for (const [key, indicator] of current) {
          const previous = typingIndicators.get(key);
          if (!previous || previous.label !== indicator.label) {
            frames.push({ event: "typing.changed", data: JSON.stringify({ label: indicator.label, typing: true }) });
          }
        }
        typingIndicators = current;
      }
    }
    if (now.getTime() - lastHeartbeatAt.getTime() >= EVENT_STREAM_HEARTBEAT_MS) {
      lastHeartbeatAt = now;
      const last = frames.at(-1);
      if (last?.event !== "cursor") {
        frames.push({
          event: "cursor",
          id: await opaqueCursor(dependencies, input, sequence, now),
          data: "{}",
        });
      }
    }
    return frames;
  }

  async function close(): Promise<void> {
    closed = true;
    await releaseOnce();
  }

  return {
    initialFrames,
    poll,
    close,
    currentSequence: () => sequence,
  };
}

type StreamDatabase = Pick<
  PrismaClient,
  | "$queryRaw"
  | "anonymousIntroduction"
  | "block"
  | "circleComment"
  | "circleMember"
  | "circlePost"
  | "connection"
  | "connectionRequest"
  | "constellationMember"
  | "constellationMessage"
  | "contentRestriction"
  | "conversation"
  | "engagementEvent"
  | "engagementStreamState"
  | "event"
  | "eventAttendee"
  | "message"
  | "moderationAction"
  | "opportunity"
  | "opportunityApplication"
  | "profile"
  | "referral"
  | "report"
  | "session"
  | "verificationToken"
>;

function idsFor(rows: readonly EventStreamRow[], sourceType: string): string[] {
  return [...new Set(rows.filter((row) => row.sourceType === sourceType).map((row) => row.sourceId))];
}

function recordMap<T extends { id: string }>(records: readonly T[]): Map<string, T> {
  return new Map(records.map((record) => [record.id, record]));
}

type ConversationAccessRecord = Readonly<{
  id: string;
  kind: string;
  status: string;
  participants: ReadonlyArray<{ userId: string; status: string; historyClearedAt?: Date | null }>;
  anonymousIntroduction: { status: string } | null;
  circle: { id: string; creatorId: string; members: ReadonlyArray<{ userId: string; status: string }> } | null;
  event: { id: string; organizerId: string; attendees: ReadonlyArray<{ userId: string; status: string }> } | null;
  constellation: { id: string; creatorId: string; status: string; members: ReadonlyArray<{ userId: string; status: string }> } | null;
}>;

function conversationAccess(record: ConversationAccessRecord, userId: string): { allowed: boolean; peerIds: string[] } {
  const participant = record.participants.find(({ userId: participantId }) => participantId === userId);
  const peerIds = record.participants.filter(({ userId: participantId }) => participantId !== userId).map(({ userId: participantId }) => participantId);
  if (record.status !== "ACTIVE" || participant?.status !== "ACTIVE") return { allowed: false, peerIds };
  if (record.kind === "ANONYMOUS" && !record.anonymousIntroduction) return { allowed: false, peerIds };
  if (record.kind === "ANONYMOUS" && !["ACCEPTED", "REVEALED"].includes(record.anonymousIntroduction!.status)) {
    return { allowed: false, peerIds };
  }
  if (record.circle) {
    const allowed = record.circle.creatorId === userId
      || record.circle.members.some((member) => member.userId === userId && member.status === "ACTIVE");
    return { allowed, peerIds };
  }
  if (record.event) {
    const allowed = record.event.organizerId === userId
      || record.event.attendees.some((attendee) => attendee.userId === userId && ["RSVP", "WAITLISTED", "ATTENDING"].includes(attendee.status));
    return { allowed, peerIds };
  }
  if (record.constellation) {
    const allowed = record.constellation.status === "ACTIVE"
      && (record.constellation.creatorId === userId
        || record.constellation.members.some((member) => member.userId === userId && member.status === "ACCEPTED"));
    return { allowed, peerIds };
  }
  return { allowed: true, peerIds };
}

/**
 * Re-evaluate every source against the current graph. Queries are grouped by
 * source type; the number of database round trips does not grow with a batch.
 */
export async function authorizeEngagementEvents(
  userId: string,
  inputRows: readonly EventStreamRow[],
  database: StreamDatabase = prisma,
): Promise<ReadonlySet<string>> {
  const rows = inputRows.filter((row) => projectEngagementInvalidation(row, true) !== null);
  if (rows.length === 0) return new Set();

  const [restrictions, excludedActors] = await Promise.all([
    activeRestrictionSet([
      "USER", "PROFILE", "PROFILE_GRAPH", "CONNECTION_REQUEST", "ANONYMOUS_INTRODUCTION", "CONVERSATION", "MESSAGE",
      "OPPORTUNITY", "OPPORTUNITY_APPLICATION", "CIRCLE", "CIRCLE_POST", "CIRCLE_COMMENT", "EVENT",
      "CONSTELLATION", "CONSTELLATION_MESSAGE",
    ], database),
    moderationExcludedUserIds(database),
  ]);
  const restrictedMessageIds = [...restrictions.ids("MESSAGE")];
  const visibleCircleActor = { ...publicActorWhere(userId), id: { notIn: [...restrictions.ids("USER")] } };
  const restrictedAnonymousConversationIds = new Set(restrictedMessageIds.length
    ? (await database.message.findMany({
      where: { id: { in: restrictedMessageIds } },
      select: { conversationId: true },
    })).map(({ conversationId }) => conversationId)
    : []);

  const conversationSelect = {
    id: true,
    kind: true,
    status: true,
    participants: { select: { userId: true, status: true, historyClearedAt: true } },
    anonymousIntroduction: { select: { status: true } },
    circle: { select: { id: true, creatorId: true, members: { where: { userId }, select: { userId: true, status: true } } } },
    event: { select: { id: true, organizerId: true, attendees: { where: { userId }, select: { userId: true, status: true } } } },
    constellation: { select: { id: true, creatorId: true, status: true, members: { where: { userId }, select: { userId: true, status: true } } } },
  } as const;

  const [
    verificationTokens,
    connectionRequests,
    connections,
    conversations,
    messages,
    introductions,
    opportunities,
    applications,
    circleMembers,
    circlePosts,
    circleComments,
    events,
    attendees,
    constellationMembers,
    constellationMessages,
    referrals,
    moderationActions,
  ] = await Promise.all([
    database.verificationToken.findMany({
      where: { id: { in: idsFor(rows, "VERIFICATION_TOKEN") }, userId },
      select: { id: true },
    }),
    database.connectionRequest.findMany({
      where: { id: { in: idsFor(rows, "CONNECTION_REQUEST") }, OR: [{ senderId: userId }, { receiverId: userId }] },
      select: { id: true, senderId: true, receiverId: true, status: true },
    }),
    database.connection.findMany({
      where: { id: { in: idsFor(rows, "CONNECTION") }, OR: [{ userAId: userId }, { userBId: userId }] },
      select: { id: true, userAId: true, userBId: true, status: true, conversation: { select: { id: true } } },
    }),
    database.conversation.findMany({ where: { id: { in: idsFor(rows, "CONVERSATION") }, participants: { some: { userId } } }, select: conversationSelect }),
    database.message.findMany({
      where: { id: { in: idsFor(rows, "MESSAGE") }, conversation: { participants: { some: { userId } } } },
      select: { id: true, senderId: true, createdAt: true, conversation: { select: conversationSelect } },
    }),
    database.anonymousIntroduction.findMany({
      where: { id: { in: idsFor(rows, "ANONYMOUS_INTRODUCTION") }, OR: [{ initiatorId: userId }, { recipientId: userId }] },
      select: { id: true, initiatorId: true, recipientId: true, status: true, terminalAt: true, respondedAt: true },
    }),
    database.opportunity.findMany({
      where: { id: { in: idsFor(rows, "OPPORTUNITY") } },
      select: { id: true, creatorId: true, visibility: true, status: true, applications: { where: { userId }, select: { id: true } } },
    }),
    database.opportunityApplication.findMany({
      where: { id: { in: idsFor(rows, "OPPORTUNITY_APPLICATION") } },
      select: { id: true, userId: true, opportunity: { select: { id: true, creatorId: true } } },
    }),
    database.circleMember.findMany({
      where: { id: { in: idsFor(rows, "CIRCLE_MEMBERSHIP") } },
      select: { id: true, userId: true, circle: { select: { id: true, creatorId: true, members: { where: { userId, role: { in: ["OWNER", "MODERATOR"] }, status: "ACTIVE" }, select: { id: true } } } } },
    }),
    database.circlePost.findMany({
      where: { id: { in: idsFor(rows, "CIRCLE_POST") }, author: visibleCircleActor, circle: { creator: visibleCircleActor } },
      select: { id: true, circle: { select: { id: true, creatorId: true, members: { where: { userId, status: "ACTIVE" }, select: { id: true } } } } },
    }),
    database.circleComment.findMany({
      where: {
        id: { in: idsFor(rows, "CIRCLE_COMMENT") }, author: visibleCircleActor,
        post: { author: visibleCircleActor, circle: { creator: visibleCircleActor } },
        OR: [{ parentId: null }, { parent: { id: { notIn: [...restrictions.ids("CIRCLE_COMMENT")] }, author: visibleCircleActor } }],
      },
      select: { id: true, post: { select: { id: true, circle: { select: { id: true, creatorId: true, members: { where: { userId, status: "ACTIVE" }, select: { id: true } } } } } } },
    }),
    database.event.findMany({
      where: { id: { in: idsFor(rows, "EVENT") } },
      select: { id: true, organizerId: true, attendees: { where: { userId, status: { in: ["RSVP", "WAITLISTED", "ATTENDING"] } }, select: { id: true } } },
    }),
    database.eventAttendee.findMany({
      where: { id: { in: idsFor(rows, "EVENT_ATTENDEE") } },
      select: { id: true, userId: true, event: { select: { id: true, organizerId: true } } },
    }),
    database.constellationMember.findMany({
      where: { id: { in: idsFor(rows, "CONSTELLATION_MEMBER") } },
      select: { id: true, userId: true, constellation: { select: { id: true, creatorId: true } } },
    }),
    database.constellationMessage.findMany({
      where: { id: { in: idsFor(rows, "CONSTELLATION_MESSAGE") } },
      select: { id: true, constellation: { select: { id: true, creatorId: true, status: true, members: { where: { userId, status: "ACCEPTED" }, select: { id: true } } } } },
    }),
    database.referral.findMany({
      where: { id: { in: idsFor(rows, "REFERRAL") }, OR: [{ inviterId: userId }, { recipientId: userId }] },
      select: { id: true },
    }),
    database.moderationAction.findMany({
      where: { id: { in: idsFor(rows, "MODERATION_ACTION") }, targetUserId: userId },
      select: { id: true },
    }),
  ]);

  const requestMap = recordMap(connectionRequests);
  const connectionMap = recordMap(connections);
  const conversationMap = recordMap(conversations);
  const messageMap = recordMap(messages);
  const introductionMap = recordMap(introductions);
  const opportunityMap = recordMap(opportunities);
  const applicationMap = recordMap(applications);
  const circleMemberMap = recordMap(circleMembers);
  const circlePostMap = recordMap(circlePosts);
  const circleCommentMap = recordMap(circleComments);
  const eventMap = recordMap(events);
  const attendeeMap = recordMap(attendees);
  const constellationMemberMap = recordMap(constellationMembers);
  const constellationMessageMap = recordMap(constellationMessages);
  const verificationIds = new Set(verificationTokens.map(({ id }) => id));
  const referralIds = new Set(referrals.map(({ id }) => id));
  const moderationActionIds = new Set(moderationActions.map(({ id }) => id));

  const peerIds = new Set<string>();
  for (const request of connectionRequests) peerIds.add(request.senderId === userId ? request.receiverId : request.senderId);
  for (const connection of connections) peerIds.add(connection.userAId === userId ? connection.userBId : connection.userAId);
  for (const conversation of conversations) for (const peerId of conversationAccess(conversation, userId).peerIds) peerIds.add(peerId);
  for (const message of messages) for (const peerId of conversationAccess(message.conversation, userId).peerIds) peerIds.add(peerId);
  for (const introduction of introductions) peerIds.add(introduction.initiatorId === userId ? introduction.recipientId : introduction.initiatorId);
  for (const row of rows) if (row.actorId && row.actorId !== userId) peerIds.add(row.actorId);

  const peerList = [...peerIds];
  const [blocks, unsafeReports] = peerList.length === 0 ? [[], []] : await Promise.all([
    database.block.findMany({
      where: { OR: [
        { blockerId: userId, blockedId: { in: peerList } },
        { blockedId: userId, blockerId: { in: peerList } },
      ] },
      select: { blockerId: true, blockedId: true },
    }),
    database.report.findMany({
      where: {
        status: { in: ["OPEN", "REVIEWING"] },
        reason: { in: [...SAFETY_REPORT_REASONS] },
        OR: [
          { reporterId: userId, reportedUserId: { in: peerList } },
          { reportedUserId: userId, reporterId: { in: peerList } },
        ],
      },
      select: { reporterId: true, reportedUserId: true },
    }),
  ]);
  const unsafePeers = new Set<string>();
  for (const block of blocks) unsafePeers.add(block.blockerId === userId ? block.blockedId : block.blockerId);
  for (const report of unsafeReports) {
    const peerId = report.reporterId === userId ? report.reportedUserId : report.reporterId;
    if (peerId) unsafePeers.add(peerId);
  }

  const authorized = new Set<string>();
  for (const row of rows) {
    const directSubject = moderationSubjectForSource(row.sourceType);
    if (directSubject && restrictions.has(directSubject, row.sourceId)) continue;
    if (row.actorId && excludedActors.has(row.actorId)) continue;
    if (row.sourceType === "CONVERSATION" && restrictedAnonymousConversationIds.has(row.sourceId)) continue;
    let allowed = false;
    let bypassPeerSafety = false;
    if (row.sourceType === "VERIFICATION_TOKEN") allowed = verificationIds.has(row.sourceId);
    else if (row.sourceType === "REFERRAL") allowed = referralIds.has(row.sourceId);
    else if (row.sourceType === "MODERATION_ACTION") allowed = moderationActionIds.has(row.sourceId);
    else if (row.sourceType === "CONNECTION_REQUEST") {
      const record = requestMap.get(row.sourceId);
      const peerId = record ? (record.senderId === userId ? record.receiverId : record.senderId) : null;
      allowed = Boolean(record && record.status !== "CANCELLED" && peerId && !unsafePeers.has(peerId));
    } else if (row.sourceType === "CONNECTION") {
      const record = connectionMap.get(row.sourceId);
      const peerId = record ? (record.userAId === userId ? record.userBId : record.userAId) : null;
      allowed = Boolean(record?.status === "ACTIVE" && peerId && !unsafePeers.has(peerId)
        && (!record.conversation || !restrictions.has("CONVERSATION", record.conversation.id)));
    } else if (row.sourceType === "CONVERSATION") {
      const record = conversationMap.get(row.sourceId);
      if (row.eventType === "CONVERSATION_HISTORY_CLEARED") {
        // Clearing is a viewer-private revocation, including ended anonymous
        // history. Do not gate this invalidation on an active peer relation.
        const cutoff = record?.participants.find((participant) => participant.userId === userId)?.historyClearedAt;
        if (cutoff && row.actorId === null && row.occurredAt >= cutoff) authorized.add(row.id);
        continue;
      }
      const access = record ? conversationAccess(record, userId) : { allowed: false, peerIds: [] };
      const historyClearedAt = record?.participants.find((participant) => participant.userId === userId)?.historyClearedAt;
      if (row.eventType.startsWith("ANONYMOUS_MESSAGE_") && !isMessageInHistory(row.occurredAt, historyClearedAt)) continue;
      const parentVisible = Boolean(record
        && (!record.circle || !restrictions.has("CIRCLE", record.circle.id))
        && (!record.event || !restrictions.has("EVENT", record.event.id))
        && (!record.constellation || !restrictions.has("CONSTELLATION", record.constellation.id)));
      allowed = parentVisible && access.allowed && access.peerIds.every((peerId) => !unsafePeers.has(peerId));
    } else if (row.sourceType === "MESSAGE") {
      const record = messageMap.get(row.sourceId);
      const access = record ? conversationAccess(record.conversation, userId) : { allowed: false, peerIds: [] };
      const historyClearedAt = record?.conversation.participants.find((participant) => participant.userId === userId)?.historyClearedAt;
      if (record && !isMessageInHistory(record.createdAt, historyClearedAt)) continue;
      const parentVisible = Boolean(record
        && !restrictions.has("CONVERSATION", record.conversation.id)
        && (!record.conversation.circle || !restrictions.has("CIRCLE", record.conversation.circle.id))
        && (!record.conversation.event || !restrictions.has("EVENT", record.conversation.event.id))
        && (!record.conversation.constellation || !restrictions.has("CONSTELLATION", record.conversation.constellation.id)));
      allowed = parentVisible && access.allowed && access.peerIds.every((peerId) => !unsafePeers.has(peerId));
    } else if (row.sourceType === "ANONYMOUS_INTRODUCTION") {
      const record = introductionMap.get(row.sourceId);
      if (record) {
        const peerId = record.initiatorId === userId ? record.recipientId : record.initiatorId;
        const terminalAt = record.terminalAt ?? record.respondedAt;
        const currentTerminalEvent = row.eventType === "ANONYMOUS_INTRODUCTION_UPDATED"
          && terminalAt !== null
          && row.occurredAt >= terminalAt;
        bypassPeerSafety = currentTerminalEvent;
        allowed = currentTerminalEvent
          || (["PENDING", "ACCEPTED", "REVEALED"].includes(record.status) && !unsafePeers.has(peerId));
      }
    } else if (row.sourceType === "OPPORTUNITY") {
      const record = opportunityMap.get(row.sourceId);
      allowed = Boolean(record && (record.creatorId === userId || record.applications.length > 0
        || ["PUBLIC", "MATCHING_ONLY"].includes(record.visibility)));
    } else if (row.sourceType === "OPPORTUNITY_APPLICATION") {
      const record = applicationMap.get(row.sourceId);
      allowed = Boolean(record && !restrictions.has("OPPORTUNITY", record.opportunity.id)
        && (record.userId === userId || record.opportunity.creatorId === userId));
    } else if (row.sourceType === "CIRCLE_MEMBERSHIP") {
      const record = circleMemberMap.get(row.sourceId);
      allowed = Boolean(record && !restrictions.has("CIRCLE", record.circle.id)
        && (record.userId === userId || record.circle.creatorId === userId || record.circle.members.length > 0));
    } else if (row.sourceType === "CIRCLE_POST") {
      const record = circlePostMap.get(row.sourceId);
      allowed = Boolean(record && !restrictions.has("CIRCLE", record.circle.id)
        && (record.circle.creatorId === userId || record.circle.members.length > 0));
    } else if (row.sourceType === "CIRCLE_COMMENT") {
      const record = circleCommentMap.get(row.sourceId);
      allowed = Boolean(record && !restrictions.has("CIRCLE_POST", record.post.id)
        && !restrictions.has("CIRCLE", record.post.circle.id)
        && (record.post.circle.creatorId === userId || record.post.circle.members.length > 0));
    } else if (row.sourceType === "EVENT") {
      const record = eventMap.get(row.sourceId);
      allowed = Boolean(record && (record.organizerId === userId || record.attendees.length > 0));
    } else if (row.sourceType === "EVENT_ATTENDEE") {
      const record = attendeeMap.get(row.sourceId);
      allowed = Boolean(record && !restrictions.has("EVENT", record.event.id)
        && (record.userId === userId || record.event.organizerId === userId));
    } else if (row.sourceType === "CONSTELLATION_MEMBER") {
      const record = constellationMemberMap.get(row.sourceId);
      allowed = Boolean(record && !restrictions.has("CONSTELLATION", record.constellation.id)
        && (record.userId === userId || record.constellation.creatorId === userId));
    } else if (row.sourceType === "CONSTELLATION_MESSAGE") {
      const record = constellationMessageMap.get(row.sourceId);
      allowed = Boolean(record && !restrictions.has("CONSTELLATION", record.constellation.id)
        && record.constellation.status === "ACTIVE"
        && (record.constellation.creatorId === userId || record.constellation.members.length > 0));
    }
    if (allowed && (bypassPeerSafety || !row.actorId || row.actorId === userId || !unsafePeers.has(row.actorId))) {
      authorized.add(row.id);
    }
  }
  return authorized;
}

async function streamDatabaseNow(database: StreamDatabase): Promise<Date> {
  const [clock] = await database.$queryRaw<Array<{ now: Date }>>`
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS "now"
  `;
  if (!clock?.now || !Number.isFinite(clock.now.getTime())) throw new Error("Database clock is unavailable");
  return clock.now;
}

async function streamHighWater(database: StreamDatabase): Promise<bigint> {
  const [record] = await database.$queryRaw<Array<{ sequence: bigint }>>`
    SELECT CASE WHEN "is_called" THEN "last_value" ELSE 0 END::bigint AS "sequence"
    FROM "EngagementEvent_sequence_seq"
  `;
  if (!record || record.sequence < 0n) throw new Error("Engagement event high-water is unavailable");
  return record.sequence;
}

async function hasActiveStreamAccess(
  database: StreamDatabase,
  input: { userId: string; sessionId: string; now: Date },
): Promise<boolean> {
  const record = await database.session.findFirst({
    where: { id: input.sessionId, userId: input.userId, expires: { gt: input.now } },
    select: {
      user: {
        select: {
          status: true,
          emailVerifiedAt: true,
          onboardingCompleted: true,
          adultEligibilityConfirmedAt: true,
          legalAcceptances: {
            where: {
              documentVersion: {
                OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })),
              },
            },
            select: { documentVersion: { select: { kind: true, version: true, contentHash: true, effectiveAt: true } } },
          },
        },
      },
    },
  });
  if (!record || record.user.status !== "ACTIVE" || !record.user.emailVerifiedAt
    || !record.user.onboardingCompleted || !record.user.adultEligibilityConfirmedAt) return false;
  return Object.values(CURRENT_LEGAL_DOCUMENTS).every((current) =>
    record.user.legalAcceptances.some(({ documentVersion }) =>
      documentVersion.kind === current.kind && hasCurrentLegalDocumentIdentity(documentVersion),
    ),
  );
}

export function createProductionEventStreamDependencies(
  database: StreamDatabase = prisma,
): EventStreamDependencies {
  return {
    now: () => streamDatabaseNow(database),
    highWater: () => streamHighWater(database),
    deletedThrough: async (userId) => (
      await database.engagementStreamState.findUnique({
        where: { recipientId: userId },
        select: { deletedThroughSequence: true },
      })
    )?.deletedThroughSequence ?? 0n,
    hasActiveAccess: (input) => hasActiveStreamAccess(database, input),
    fetchEvents: (input) => database.engagementEvent.findMany({
      where: { recipientId: input.userId, sequence: { gt: input.after } },
      orderBy: { sequence: "asc" },
      take: input.take,
      select: {
        sequence: true,
        id: true,
        eventType: true,
        sourceType: true,
        sourceId: true,
        actorId: true,
        payload: true,
        occurredAt: true,
      },
    }),
    authorizeEvents: (userId, rows) => authorizeEngagementEvents(userId, rows, database),
    acquireLease: (input) => acquireStreamLease(input, database as never),
    renewLease: (input) => renewStreamLease(input, database as never),
    releaseLease: (input) => releaseStreamLease(input, database as never),
    createCursor: createEventStreamCursor,
    readCursor: readEventStreamCursor,
    readTypingProjection: (userId, conversationId) => readTypingProjection(userId, conversationId, database as never),
  };
}
