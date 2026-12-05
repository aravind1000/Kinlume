import { apiRoute } from "@/lib/http/route";
import { ApiError } from "@/lib/http/errors";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { eventCreateSchema, eventDirectoryQuerySchema } from "@/lib/validation/community";
import { createEvent, listEventPage } from "@/server/services/community-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const input = eventDirectoryQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!input.success) throw new ApiError(422, "VALIDATION_ERROR", "Event filters are invalid", input.error.flatten());
  return ok(await listEventPage(session.userId, input.data));
});
export const POST = apiRoute(async (request) => { enforceSameOrigin(request); const session = await requireSession(request); await enforceRateLimit({ limit: 10, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "event-create", session.userId) }); const input = await parseJson(request, eventCreateSchema); return created({ event: await createEvent(session.userId, input) }); });
