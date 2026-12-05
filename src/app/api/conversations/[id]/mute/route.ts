import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { muteSchema } from "@/lib/validation/messaging";
import { muteConversation, unmuteConversation } from "@/server/services/messaging-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id } = await context.params;
  const input = await parseJson(request, muteSchema);
  return ok({ mute: await muteConversation(session.userId, id, input.mutedUntil) });
});

export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id } = await context.params;
  return ok({ mute: await unmuteConversation(session.userId, id) });
});
