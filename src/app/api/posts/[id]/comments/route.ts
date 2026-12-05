import { apiRoute } from "@/lib/http/route";
import { ok, created } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { ApiError } from "@/lib/http/errors";
import { signalCommentCreateSchema, signalCommentQuerySchema } from "@/lib/validation/feed";
import { listSignalComments, createSignalComment } from "@/server/services/feed-service";
export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  const query = signalCommentQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) throw new ApiError(422, "VALIDATION_ERROR", "Invalid comment filters", query.error.flatten());
  return ok(await listSignalComments(session.userId, id, query.data));
});
export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-comment-create", session.userId) });
  const { id } = await context.params;
  return created({ comment: await createSignalComment(session.userId, id, await parseJson(request, signalCommentCreateSchema)) });
});
