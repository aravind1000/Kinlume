import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { connectionRequestSchema } from "@/lib/validation/connections";
import { createConnectionRequest, listConnections } from "@/server/services/connection-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  return ok(await listConnections(session.userId));
});

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 20, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "connection-fanout", session.userId) });
  const input = await parseJson(request, connectionRequestSchema);
  return created({ request: await createConnectionRequest(session.userId, input) });
});
