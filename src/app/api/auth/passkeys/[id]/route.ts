import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey, rateLimitSubjectKey } from "@/lib/security/rate-limit";
import { accountPasswordSchema } from "@/lib/validation/account-security";
import { removePasskey } from "@/server/services/passkey-service";

export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: rateLimitKey(request, "passkey-remove", session.userId), limit: 5, windowMs: 15 * 60_000 });
  await enforceRateLimit({ key: rateLimitSubjectKey("passkey-manage", session.userId), limit: 10, windowMs: 15 * 60_000 });
  const input = await parseJson(request, accountPasswordSchema);
  const { id } = await context.params;
  return ok(await removePasskey(session, id, input.currentPassword));
});
