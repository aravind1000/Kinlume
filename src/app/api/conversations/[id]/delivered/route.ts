import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { messageReceiptSchema } from "@/lib/validation/message-receipts";
import { acknowledgeMessageDelivery } from "@/server/services/messaging-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: rateLimitKey(request, "message-delivered", session.userId), limit: 120, windowMs: 60_000 });
  const { id } = await context.params;
  const input = await parseJson(request, messageReceiptSchema);
  return ok(await acknowledgeMessageDelivery(session.userId, id, input.messageIds));
});
