import { requireRole } from "@/lib/auth/authorization";
import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { getBillingOperationsHealth } from "@/server/services/billing-operations-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN"]);
  await enforceRateLimit({ limit: 120, windowMs: 60 * 60_000, key: rateLimitKey(request, "admin-billing-operations", session.userId) });
  return ok(await getBillingOperationsHealth(), { headers: { "cache-control": "private, no-store" } });
});
