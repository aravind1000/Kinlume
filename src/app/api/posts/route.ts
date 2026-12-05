import { apiRoute } from "@/lib/http/route";
import { created } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { signalCreateSchema } from "@/lib/validation/feed";
import { createSignalPost } from "@/server/services/feed-service";
export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-create", session.userId) });
  return created({ post: await createSignalPost(session.userId, await parseJson(request, signalCreateSchema)) });
});
