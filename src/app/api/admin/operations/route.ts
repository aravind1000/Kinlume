import { requireRole } from "@/lib/auth/authorization";
import { requireSession } from "@/lib/auth/session";
import { apiRoute, type RouteHandler } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { getOperationsHealth } from "@/server/services/operations-health-service";

const collect = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN"]);
  await enforceRateLimit({ limit: 120, windowMs: 60 * 60_000, key: rateLimitKey(request, "admin-operations", session.userId) });
  return ok(await getOperationsHealth(session));
});

// Apply to failures and denied requests too, after the common API boundary.
export const GET: RouteHandler = async (request, context) => {
  const response = await collect(request, context);
  response.headers.set("cache-control", "private, no-store");
  return response;
};
