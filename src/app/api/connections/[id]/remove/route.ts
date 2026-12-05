import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { connectionRemovalSchema } from "@/lib/validation/connections";
import { removeConnection } from "@/server/services/connection-removal-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60_000, key: rateLimitKey(request, "connection-remove", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, connectionRemovalSchema);
  return ok(await removeConnection(session.userId, id, input));
});
