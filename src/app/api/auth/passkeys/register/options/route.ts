import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { setPasskeyCookie } from "@/lib/auth/passkey-cookie";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey, rateLimitSubjectKey } from "@/lib/security/rate-limit";
import { passkeyRegistrationOptionsSchema } from "@/lib/validation/passkeys";
import { beginPasskeyRegistration } from "@/server/services/passkey-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: rateLimitKey(request, "passkey-register", session.userId), limit: 5, windowMs: 15 * 60_000 });
  await enforceRateLimit({ key: rateLimitSubjectKey("passkey-manage", session.userId), limit: 10, windowMs: 15 * 60_000 });
  const input = await parseJson(request, passkeyRegistrationOptionsSchema);
  const result = await beginPasskeyRegistration(session, input.currentPassword);
  const response = ok({ options: result.options });
  setPasskeyCookie(response, "REGISTER", result.token);
  return response;
});
