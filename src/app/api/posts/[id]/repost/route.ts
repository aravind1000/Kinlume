import { apiRoute } from "@/lib/http/route";
import { created } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { signalRepostSchema } from "@/lib/validation/feed";
import { repostSignal } from "@/server/services/feed-service";
export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "signal-repost", session.userId) });
  const { id } = await context.params; const input = request.body === null ? signalRepostSchema.parse({}) : await parseJson(request, signalRepostSchema);
  return created({ post: await repostSignal(session.userId, id, input.commentary) });
});
