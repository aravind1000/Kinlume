import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { conversationInboxSchema } from "@/lib/validation/messaging";
import { updateConversationInbox } from "@/server/services/messaging-service";

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 90, windowMs: 60_000, key: rateLimitKey(request, "conversation-inbox", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, conversationInboxSchema);
  return ok({ inbox: await updateConversationInbox(session.userId, id, input) });
});
