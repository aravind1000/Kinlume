import { apiRoute } from "@/lib/http/route";
import { created } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { opportunityApplySchema } from "@/lib/validation/opportunities";
import { applyToOpportunity } from "@/server/services/opportunity-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "opportunity-apply", session.userId) });
  const { id } = await context.params;
  const { message } = await parseJson(request, opportunityApplySchema);
  return created({ application: await applyToOpportunity(session.userId, id, message) });
});
