import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { parseJson, enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey, rateLimitSubjectKey } from "@/lib/security/rate-limit";
import { resetPasswordSchema } from "@/lib/validation/auth";
import { resetPassword } from "@/server/services/auth-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await enforceRateLimit({ limit: 5, windowMs: 60 * 60_000, key: rateLimitKey(request, "password-reset-confirm") });
  const input = await parseJson(request, resetPasswordSchema);
  await enforceRateLimit({ limit: 5, windowMs: 60 * 60_000, key: rateLimitSubjectKey("password-reset-token", input.token) });
  await resetPassword(input.token, input.password);
  return ok({ reset: true });
});
