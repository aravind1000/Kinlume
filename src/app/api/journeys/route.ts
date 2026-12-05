import { apiRoute } from "@/lib/http/route"; import { created, ok } from "@/lib/http/responses"; import { requireSession } from "@/lib/auth/session"; import { enforceSameOrigin, parseJson } from "@/lib/security/request"; import { journeyCreateSchema, journeyDirectorySchema } from "@/lib/validation/social"; import { createJourney, listJourneyPage } from "@/server/services/social-service"; import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { ApiError } from "@/lib/http/errors";
export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const input = journeyDirectorySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!input.success) throw new ApiError(422, "VALIDATION_ERROR", "Journey filters are invalid", input.error.flatten());
  return ok(await listJourneyPage(session.userId, input.data));
});
export const POST = apiRoute(async (request) => { enforceSameOrigin(request); const session = await requireSession(request); await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "journeys-create", session.userId) }); const input = await parseJson(request, journeyCreateSchema); return created({ journey: await createJourney(session.userId, input) }); });
