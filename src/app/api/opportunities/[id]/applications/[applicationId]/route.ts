import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { applicationReviewSchema } from "@/lib/validation/opportunities";
import { reviewOpportunityApplication } from "@/server/services/opportunity-service";

export const PATCH = apiRoute<{ id: string; applicationId: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id, applicationId } = await context.params;
  const { status } = await parseJson(request, applicationReviewSchema);
  return ok({ application: await reviewOpportunityApplication(session.userId, id, applicationId, status) });
});
