import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { deleteMessage, editMessage } from "@/server/services/messaging-service";
import { messageEditSchema } from "@/lib/validation/messaging";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "message-edit", session.userId) });
  const { id } = await context.params;
  const { body } = await parseJson(request, messageEditSchema);
  return ok({ message: await editMessage(session.userId, id, body) });
});

export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "message-delete", session.userId) });
  const { id } = await context.params;
  return ok(await deleteMessage(session.userId, id));
});
