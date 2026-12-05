import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { facilitateConstellation, listConstellationMessages } from "@/server/services/constellation-service";
import { consumeUsage } from "@/server/services/usage-service";
import { prisma } from "@/lib/db/prisma";
import { notFound } from "@/lib/http/errors";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "constellation-facilitator", session.userId) });
  const { id } = await context.params;
  await listConstellationMessages(session.userId, id, 1);
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { planCode: true } });
  if (!user) throw notFound("User");
  const usage = await consumeUsage(session.userId, user.planCode, "AI_QUERY");
  const result = await facilitateConstellation(session.userId, id);
  return ok({ facilitator: result, usage });
});
