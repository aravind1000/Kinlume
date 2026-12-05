import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { checkoutSchema } from "@/lib/validation/account";
import { createCheckout } from "@/server/services/billing-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: `billing-write:${session.userId}`, limit: 10, windowMs: 60_000 });
  const { planCode } = await parseJson(request, checkoutSchema);
  return ok(await createCheckout(session.userId, planCode));
});
