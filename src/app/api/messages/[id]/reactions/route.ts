import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { reactionSchema } from "@/lib/validation/messaging";
import { reactToMessage } from "@/server/services/messaging-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "message-reaction", session.userId) });
  const { id } = await context.params;
  const { emoji } = await parseJson(request, reactionSchema);
  return created({ reaction: await reactToMessage(session.userId, id, emoji) });
});

export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "message-reaction", session.userId) });
  const { id } = await context.params;
  const { emoji } = await parseJson(request, reactionSchema);
  return ok({ reaction: await reactToMessage(session.userId, id, emoji, false) });
});
