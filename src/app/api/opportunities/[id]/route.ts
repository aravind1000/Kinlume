import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { opportunityUpdateSchema } from "@/lib/validation/opportunities";
import { getOpportunity, updateOpportunity } from "@/server/services/opportunity-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  const { id } = await context.params;
  return ok({ opportunity: await getOpportunity(session.userId, id) });
});

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "opportunity-update", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, opportunityUpdateSchema);
  return ok({ opportunity: await updateOpportunity(session.userId, id, input) });
});
