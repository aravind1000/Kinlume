import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { typingSchema } from "@/lib/validation/messaging";
import { setTyping } from "@/server/services/messaging-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 120, windowMs: 60_000, key: rateLimitKey(request, "conversation-typing", session.userId) });
  const { id } = await context.params;
  const { typing, clientInstanceKey } = await parseJson(request, typingSchema);
  return ok(await setTyping(session.userId, id, typing, clientInstanceKey));
});
