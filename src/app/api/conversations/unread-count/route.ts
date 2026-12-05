import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { countUnreadConversations } from "@/server/services/message-unread-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  return ok({ unreadConversationCount: await countUnreadConversations(session.userId) });
});
