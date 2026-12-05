import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { journeyPostSchema } from "@/lib/validation/social";
import { updateJourneyPost, deleteJourneyPost } from "@/server/services/journey-service";

export const PATCH = apiRoute<{ id: string; postId: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request); const { id, postId } = await context.params;
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "journey-post-update", session.userId) });
  return ok({ post: await updateJourneyPost(session.userId, id, postId, await parseJson(request, journeyPostSchema)) });
});
export const DELETE = apiRoute<{ id: string; postId: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request); const { id, postId } = await context.params;
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "journey-post-delete", session.userId) });
  return ok(await deleteJourneyPost(session.userId, id, postId));
});
