import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/authorization";
import { enforceSameOrigin } from "@/lib/security/request";
import { claimModerationReviewCase } from "@/server/services/moderation-review-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  requireRole(session, ["ADMIN", "MODERATOR"]);
  const { id } = await context.params;
  return ok({ review: await claimModerationReviewCase(session, id) }, { headers: { "cache-control": "private, no-store" } });
});
