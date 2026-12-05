import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { journeyUpdateSchema } from "@/lib/validation/social";
import { getJourney, updateJourney } from "@/server/services/journey-service";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  return ok({ journey: await getJourney(session.userId, id) });
});
export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request); const { id } = await context.params;
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "journey-update", session.userId) });
  return ok({ journey: await updateJourney(session.userId, id, await parseJson(request, journeyUpdateSchema)) });
});
