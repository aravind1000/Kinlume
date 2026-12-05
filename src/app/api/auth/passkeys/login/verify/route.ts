import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { setSessionCookie } from "@/lib/auth/session";
import { readPasskeyCookie, setPasskeyCookie } from "@/lib/auth/passkey-cookie";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { passkeyAuthenticationSchema } from "@/lib/validation/passkeys";
import { finishPasskeyAuthentication } from "@/server/services/passkey-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await enforceRateLimit({ key: rateLimitKey(request, "passkey-login-verify"), limit: 15, windowMs: 15 * 60_000 });
  const input = await parseJson(request, passkeyAuthenticationSchema);
  const result = await finishPasskeyAuthentication(readPasskeyCookie(request, "AUTHENTICATE"), input);
  const response = ok({ user: result.user });
  setSessionCookie(response, result.token);
  setPasskeyCookie(response, "AUTHENTICATE", null);
  return response;
});
