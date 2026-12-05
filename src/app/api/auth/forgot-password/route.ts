import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { parseJson, enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey, rateLimitSubjectKey } from "@/lib/security/rate-limit";
import { requestPasswordResetSchema } from "@/lib/validation/auth";
import { createPasswordReset } from "@/server/services/auth-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await enforceRateLimit({ limit: 4, windowMs: 60 * 60_000, key: rateLimitKey(request, "password-reset") });
  const { email } = await parseJson(request, requestPasswordResetSchema);
  await enforceRateLimit({ limit: 4, windowMs: 60 * 60_000, key: rateLimitSubjectKey("password-reset-account", email) });
  const developmentToken = await createPasswordReset(email);
  return ok({ accepted: true, ...(developmentToken ? { developmentToken } : {}) });
});
