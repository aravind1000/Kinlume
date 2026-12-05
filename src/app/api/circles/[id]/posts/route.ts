import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { ApiError } from "@/lib/http/errors";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { circlePostSchema, circleDiscussionQuerySchema } from "@/lib/validation/community";
import { createDiscussionPost, listDiscussionPosts } from "@/server/services/circle-discussion-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  const query = circleDiscussionQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) throw new ApiError(422, "VALIDATION_ERROR", "Invalid discussion filters", query.error.flatten());
  return ok(await listDiscussionPosts(session.userId, id, query.data));
});
export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-post", session.userId) });
  const { id } = await context.params; const input = await parseJson(request, circlePostSchema.strict());
  return created({ post: await createDiscussionPost(session.userId, id, input) });
});
