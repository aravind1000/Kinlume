import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { onboardingSchema } from "@/lib/validation/profile";
import { completeOnboarding } from "@/server/services/profile-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "onboarding", session.userId) });
  const input = await parseJson(request, onboardingSchema);
  return ok(await completeOnboarding(session.userId, input));
});
