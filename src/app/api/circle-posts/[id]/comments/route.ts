import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { ApiError } from "@/lib/http/errors";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { circleDiscussionCommentSchema, circleDiscussionCommentQuerySchema } from "@/lib/validation/community";
import { createDiscussionComment, listDiscussionComments } from "@/server/services/circle-discussion-service";
export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  const query = circleDiscussionCommentQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) throw new ApiError(422, "VALIDATION_ERROR", "Invalid comment filters", query.error.flatten());
  return ok(await listDiscussionComments(session.userId, id, query.data));
});
export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-comments", session.userId) });
  const { id } = await context.params; const input = await parseJson(request, circleDiscussionCommentSchema);
  return created({ comment: await createDiscussionComment(session.userId, id, input) });
});
