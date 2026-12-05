import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { clearSessionCookie, requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { changePasswordSchema } from "@/lib/validation/account-security";
import { changeAccountPassword } from "@/server/services/account-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: rateLimitKey(request, "account-security", session.userId), limit: 5, windowMs: 15 * 60_000 });
  const input = await parseJson(request, changePasswordSchema);
  await changeAccountPassword(session.userId, input.currentPassword, input.password);
  const response = ok({ changed: true });
  clearSessionCookie(response);
  return response;
});
