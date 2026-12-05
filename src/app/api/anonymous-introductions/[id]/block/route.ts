import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { anonymousBlockSchema } from "@/lib/validation/messaging";
import { blockAnonymousIntroduction } from "@/server/services/anonymous-introduction-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 20, windowMs: 60 * 60_000, key: rateLimitKey(request, "anonymous-block", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, anonymousBlockSchema);
  return ok({ introduction: await blockAnonymousIntroduction(session.userId, id, input.reason) });
});
