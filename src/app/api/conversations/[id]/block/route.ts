import { z } from "zod";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { blockConversationPeer } from "@/server/services/moderation-service";

const conversationBlockSchema = z.object({ reason: z.string().trim().max(500).optional() });

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "conversation-block", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, conversationBlockSchema);
  return ok(await blockConversationPeer(session.userId, id, input.reason));
});
