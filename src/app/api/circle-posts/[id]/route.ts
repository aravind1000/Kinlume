import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { circleDiscussionUpdateSchema } from "@/lib/validation/community";
import { getDiscussionPost, updateDiscussionPost, deleteDiscussionPost } from "@/server/services/circle-discussion-service";
export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  return ok({ post: await getDiscussionPost(session.userId, id) });
});
export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-post-update", session.userId) });
  const { id } = await context.params; const input = await parseJson(request, circleDiscussionUpdateSchema);
  return ok({ post: await updateDiscussionPost(session.userId, id, input) });
});
export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-post-delete", session.userId) });
  const { id } = await context.params; return ok(await deleteDiscussionPost(session.userId, id));
});
