import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { cancelSubscription } from "@/server/services/billing-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: `billing-write:${session.userId}`, limit: 10, windowMs: 60_000 });
  return ok(await cancelSubscription(session.userId));
});
