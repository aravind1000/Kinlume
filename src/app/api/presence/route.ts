import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { badRequest } from "@/lib/http/errors";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { getPresenceSnapshot, heartbeatPresence } from "@/server/services/presence-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  for (const key of request.nextUrl.searchParams.keys()) {
    if (key !== "userId") throw badRequest(`Unknown presence query parameter '${key}'`);
  }
  await enforceRateLimit({
    limit: 120,
    windowMs: 60_000,
    key: rateLimitKey(request, "presence-snapshot", session.userId),
  });
  return ok(await getPresenceSnapshot(session.userId, request.nextUrl.searchParams.getAll("userId")));
});

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({
    limit: 6,
    windowMs: 60_000,
    key: rateLimitKey(request, "presence-heartbeat", session.userId),
  });
  return ok(await heartbeatPresence(session.userId));
});
