import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import { requireSession, SESSION_COOKIE } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";
import { badRequest, unauthenticated } from "@/lib/http/errors";
import { apiRoute } from "@/lib/http/route";
import { logger } from "@/lib/logging/logger";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import {
  createEventStreamHttpResponse,
  createProductionEventStreamDependencies,
  EVENT_STREAM_SCOPE,
  openEventStreamConnection,
} from "@/server/services/event-stream-service";
import { hashStreamIpKey } from "@/server/services/stream-lease";
import { recordOperationSignal } from "@/lib/observability";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const STREAM_QUERY_KEYS = new Set(["after", "conversation"]);
const MAX_CURSOR_LENGTH = 4_096;
const safeConversationId = /^[A-Za-z0-9_-]{1,191}$/;

function singleQueryValue(request: NextRequest, name: string): string | undefined {
  const values = request.nextUrl.searchParams.getAll(name);
  if (values.length > 1) throw badRequest(`Query parameter '${name}' may appear only once`);
  return values[0];
}

function safeCursor(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.length < 1 || value.length > MAX_CURSOR_LENGTH || value.trim() !== value || /[\u0000-\u001F\u007F]/u.test(value)) {
    throw badRequest("Invalid event stream cursor");
  }
  return value;
}

function streamRequestInput(request: NextRequest): Readonly<{
  cursorToken?: string;
  conversationId?: string;
}> {
  for (const key of request.nextUrl.searchParams.keys()) {
    if (!STREAM_QUERY_KEYS.has(key)) throw badRequest(`Unknown event stream query parameter '${key}'`);
  }
  const after = singleQueryValue(request, "after");
  const conversation = singleQueryValue(request, "conversation");
  if (conversation !== undefined && !safeConversationId.test(conversation)) {
    throw badRequest("Invalid conversation identifier");
  }
  // An explicit query cursor takes precedence so clients can deliberately
  // replace a browser-managed Last-Event-ID value.
  const cursorToken = safeCursor(after ?? request.headers.get("last-event-id") ?? undefined);
  return {
    ...(cursorToken ? { cursorToken } : {}),
    ...(conversation ? { conversationId: conversation } : {}),
  };
}

export const GET = apiRoute(async (request: NextRequest): Promise<Response> => {
  const setupStartedAt = performance.now();
  try {
    const networkKey = rateLimitKey(request, "event-stream-network");
    await enforceRateLimit({ key: networkKey, limit: 120, windowMs: 60_000 });
    const streamInput = streamRequestInput(request);

    const session = await requireSession(request);
    await enforceRateLimit({
      key: rateLimitKey(request, "event-stream-user", session.userId),
      limit: 30,
      windowMs: 60_000,
    });

    const rawSessionToken = request.cookies.get(SESSION_COOKIE)?.value;
    if (!rawSessionToken) throw unauthenticated();
    const persistedSession = await prisma.session.findFirst({
      where: { sessionToken: hashOpaqueToken(rawSessionToken), userId: session.userId },
      select: { id: true, userId: true },
    });
    if (!persistedSession || persistedSession.userId !== session.userId) throw unauthenticated();

    const connection = await openEventStreamConnection({
      connectionId: randomUUID(),
      userId: session.userId,
      sessionId: persistedSession.id,
      ipKey: hashStreamIpKey(networkKey),
      scope: EVENT_STREAM_SCOPE,
      ...streamInput,
    }, createProductionEventStreamDependencies());

    logger.info("event_stream.open", {
      setupDurationMs: Math.max(0, Math.round(performance.now() - setupStartedAt)),
    });
    recordOperationSignal("stream.lifecycle", { action: "open", outcome: "success" });
    if (streamInput.cursorToken) recordOperationSignal("stream.lifecycle", { action: "reconnect", outcome: "success" });
    return createEventStreamHttpResponse({
      connection,
      signal: request.signal,
      onTerminal: ({ outcome, durationMs }) => {
        recordOperationSignal("stream.lifecycle", { action: "close", outcome: outcome === "error" ? "error" : "success" });
        const context = { outcome, durationMs };
        if (outcome === "error") logger.error("event_stream.error", context);
        else logger.info("event_stream.close", context);
      },
    });
  } catch (rawError) {
    recordOperationSignal("stream.lifecycle", { action: "rejected", outcome: "error" });
    logger.warn("event_stream.open_failed", {
      setupDurationMs: Math.max(0, Math.round(performance.now() - setupStartedAt)),
      error: rawError,
    });
    throw rawError;
  }
});
