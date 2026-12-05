import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { listConversations } from "@/server/services/messaging-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  return ok({ conversations: await listConversations(session.userId) });
});
