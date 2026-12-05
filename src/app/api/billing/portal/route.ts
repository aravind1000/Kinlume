import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { createBillingPortal } from "@/server/services/billing-service";
import { enforceRateLimit } from "@/lib/security/rate-limit";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: `billing-write:${session.userId}`, limit: 10, windowMs: 60_000 });
  return ok(await createBillingPortal(session.userId));
});
