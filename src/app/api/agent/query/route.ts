import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { agentQuerySchema } from "@/lib/validation/agent";
import { queryNexusAgent } from "@/server/services/agent-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 20, windowMs: 60_000, key: rateLimitKey(request, "agent-query", session.userId) });
  const { query, scope } = await parseJson(request, agentQuerySchema);
  return ok(await queryNexusAgent(session.userId, query, scope));
});
