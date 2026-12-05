import { apiRoute } from "@/lib/http/route";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { accountPasswordSchema } from "@/lib/validation/account-security";
import { exportAccount } from "@/server/services/account-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: rateLimitKey(request, "account-export", session.userId), limit: 3, windowMs: 60 * 60_000 });
  const input = await parseJson(request, accountPasswordSchema);
  return Response.json(await exportAccount(session.userId, input.currentPassword), {
    headers: { "Cache-Control": "private, no-store", "Content-Disposition": 'attachment; filename="kinlume-account.json"', "X-Content-Type-Options": "nosniff" },
  });
});
