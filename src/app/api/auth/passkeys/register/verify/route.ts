import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { readPasskeyCookie, setPasskeyCookie } from "@/lib/auth/passkey-cookie";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { passkeyRegistrationSchema } from "@/lib/validation/passkeys";
import { finishPasskeyRegistration } from "@/server/services/passkey-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: rateLimitKey(request, "passkey-register-verify", session.userId), limit: 10, windowMs: 15 * 60_000 });
  const input = await parseJson(request, passkeyRegistrationSchema);
  const passkey = await finishPasskeyRegistration(session, readPasskeyCookie(request, "REGISTER"), input);
  const response = ok({ passkey });
  setPasskeyCookie(response, "REGISTER", null);
  return response;
});
