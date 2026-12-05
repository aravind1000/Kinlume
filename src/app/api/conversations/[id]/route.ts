import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { deleteConversationForViewer, getConversation } from "@/server/services/messaging-service";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { conversationDeleteSchema } from "@/lib/validation/messaging";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  const { id } = await context.params;
  return ok({ conversation: await getConversation(session.userId, id) });
});

export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60_000, key: rateLimitKey(request, "conversation-delete", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, conversationDeleteSchema);
  return ok(await deleteConversationForViewer(session.userId, id, input.clientMutationId));
});
