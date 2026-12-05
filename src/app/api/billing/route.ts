import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { getBillingOverview } from "@/server/services/billing-service";
import { parsePlanCurrency } from "@/server/services/plan-catalog-request";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  await enforceRateLimit({ key: `billing-read:${session.userId}`, limit: 30, windowMs: 60_000 });
  return ok(await getBillingOverview(session.userId, parsePlanCurrency(request.nextUrl.searchParams)), {
    headers: { "Cache-Control": "private, no-store" },
  });
});
