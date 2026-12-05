import { apiRoute } from "@/lib/http/route"; import { ok } from "@/lib/http/responses"; import { requireSession } from "@/lib/auth/session"; import { cancelEvent, getEvent, updateEvent } from "@/server/services/community-service";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { eventUpdateSchema } from "@/lib/validation/community";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
export const GET = apiRoute<{ id: string }>(async (request, context) => { const session = await requireSession(request); const { id } = await context.params; return ok({ event: await getEvent(session.userId, id) }); });
export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "event-update", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, eventUpdateSchema);
  return ok({ event: await updateEvent(session.userId, id, input) });
});
export const DELETE = apiRoute<{ id: string }>(async (request, context) => { enforceSameOrigin(request); const session = await requireSession(request); const { id } = await context.params; return ok({ event: await cancelEvent(session.userId, id) }); });
