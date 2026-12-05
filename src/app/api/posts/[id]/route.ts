import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { signalUpdateSchema } from "@/lib/validation/feed";
import { getSignalPost, updateSignalPost, deleteSignalPost } from "@/server/services/feed-service";
export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  return ok({ post: await getSignalPost(session.userId, id) });
});
export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-update", session.userId) });
  const { id } = await context.params; return ok({ post: await updateSignalPost(session.userId, id, await parseJson(request, signalUpdateSchema)) });
});
export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-delete", session.userId) });
  const { id } = await context.params; return ok(await deleteSignalPost(session.userId, id));
});
