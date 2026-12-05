import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { summarizeConversation } from "@/ai/services/nexus-ai";
import { listMessages } from "@/server/services/messaging-service";
import { consumeUsage } from "@/server/services/usage-service";
import { prisma } from "@/lib/db/prisma";
import { notFound } from "@/lib/http/errors";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 12, windowMs: 60 * 60_000, key: rateLimitKey(request, "conversation-summary", session.userId) });
  const { id } = await context.params;
  const thread = await listMessages(session.userId, id, 100);
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { planCode: true } });
  if (!user) throw notFound("User");
  const usage = await consumeUsage(session.userId, user.planCode, "AI_QUERY");
  const messages = thread.messages.map((message) => {
    const profile = message.sender && "profile" in message.sender ? message.sender.profile : null;
    const sender = message.mine || message.senderId === session.userId
      ? "You"
      : [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") || "Anonymous participant";
    return { sender, body: message.body };
  });
  return ok({ summary: await summarizeConversation(messages, session.userId), usage });
});
