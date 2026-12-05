import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/authorization";
import { enforceSameOrigin } from "@/lib/security/request";
import { claimModerationAppealCase } from "@/server/services/appeal-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  requireRole(session, ["ADMIN", "MODERATOR"]);
  const { id } = await context.params;
  return ok({ appeal: await claimModerationAppealCase(session, id) }, { headers: { "cache-control": "private, no-store" } });
});
