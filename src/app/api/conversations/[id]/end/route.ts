import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { enforceSameOrigin } from "@/lib/security/request";
import { endAnonymousConversation } from "@/server/services/messaging-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({
    limit: 30,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "anonymous-decision", session.userId),
  });
  const { id } = await context.params;
  return ok(await endAnonymousConversation(session.userId, id));
});
