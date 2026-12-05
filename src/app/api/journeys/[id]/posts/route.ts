import { apiRoute } from "@/lib/http/route"; import { created, ok } from "@/lib/http/responses"; import { requireSession } from "@/lib/auth/session"; import { enforceSameOrigin, parseJson } from "@/lib/security/request"; import { journeyPostSchema, journeyHistorySchema } from "@/lib/validation/social"; import { addJourneyPost, listJourneyPosts } from "@/server/services/social-service"; import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { ApiError } from "@/lib/http/errors";
export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  const input = journeyHistorySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!input.success) throw new ApiError(422, "VALIDATION_ERROR", "Journey history filters are invalid", input.error.flatten());
  return ok(await listJourneyPosts(session.userId, id, input.data));
});
export const POST = apiRoute<{ id: string }>(async (request, context) => { enforceSameOrigin(request); const session = await requireSession(request); await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "journey-posts", session.userId) }); const { id } = await context.params; const input = await parseJson(request, journeyPostSchema); return created({ post: await addJourneyPost(session.userId, id, input.body, input.progress) }); });
