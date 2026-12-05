import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/authorization";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { moderationReviewDecisionSchema } from "@/lib/validation/moderation";
import { requireAdminElevation } from "@/server/services/admin-elevation-service";
import { decideModerationReviewCase, getModerationReviewCase } from "@/server/services/moderation-review-service";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN", "MODERATOR"]);
  const { id } = await context.params;
  return ok({ review: await getModerationReviewCase(session, id) }, { headers: { "cache-control": "private, no-store" } });
});

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "MODERATION_WRITE");
  const { id } = await context.params;
  const input = await parseJson(request, moderationReviewDecisionSchema);
  return ok({ review: await decideModerationReviewCase(credential, id, input) }, { headers: { "cache-control": "private, no-store" } });
});
