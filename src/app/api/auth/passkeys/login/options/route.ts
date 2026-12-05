import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { setPasskeyCookie } from "@/lib/auth/passkey-cookie";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { passkeyOptionsSchema } from "@/lib/validation/passkeys";
import { beginPasskeyAuthentication } from "@/server/services/passkey-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await enforceRateLimit({ key: rateLimitKey(request, "passkey-login"), limit: 15, windowMs: 15 * 60_000 });
  await parseJson(request, passkeyOptionsSchema);
  const result = await beginPasskeyAuthentication();
  const response = ok({ options: result.options });
  setPasskeyCookie(response, "AUTHENTICATE", result.token);
  return response;
});
