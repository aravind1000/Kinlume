import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { signalCommentUpdateSchema } from "@/lib/validation/feed";
import { updateSignalComment, deleteSignalComment } from "@/server/services/feed-service";
export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-comment-update", session.userId) });
  const { id } = await context.params; return ok({ comment: await updateSignalComment(session.userId, id, await parseJson(request, signalCommentUpdateSchema)) });
});
export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-comment-delete", session.userId) });
  const { id } = await context.params; return ok(await deleteSignalComment(session.userId, id));
});
