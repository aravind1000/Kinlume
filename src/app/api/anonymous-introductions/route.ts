import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { anonymousIntroductionSchema } from "@/lib/validation/messaging";
import { createAnonymousIntroduction, listAnonymousIntroductions } from "@/server/services/anonymous-introduction-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  return ok({ introductions: await listAnonymousIntroductions(session.userId) });
});

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "anonymous-introduction", session.userId) });
  const input = await parseJson(request, anonymousIntroductionSchema);
  return created({ introduction: await createAnonymousIntroduction(session.userId, input) });
});
