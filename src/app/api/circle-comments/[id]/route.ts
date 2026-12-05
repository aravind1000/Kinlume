import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { circleDiscussionCommentUpdateSchema } from "@/lib/validation/community";
import { updateDiscussionComment, deleteDiscussionComment } from "@/server/services/circle-discussion-service";
export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-comment-update", session.userId) });
  const { id } = await context.params; const input = await parseJson(request, circleDiscussionCommentUpdateSchema);
  return ok({ comment: await updateDiscussionComment(session.userId, id, input) });
});
export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-comment-delete", session.userId) });
  const { id } = await context.params; return ok(await deleteDiscussionComment(session.userId, id));
});
