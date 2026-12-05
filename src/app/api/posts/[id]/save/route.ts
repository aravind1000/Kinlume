import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { setSignalSaved } from "@/server/services/feed-service";
export const PUT = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 120, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-save", session.userId) });
  const { id } = await context.params; return ok({ post: await setSignalSaved(session.userId, id, true) });
});
export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 120, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-save", session.userId) });
  const { id } = await context.params; return ok({ post: await setSignalSaved(session.userId, id, false) });
});
