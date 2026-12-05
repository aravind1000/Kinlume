import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { appealResolutionSchema } from "@/lib/validation/moderation";
import { requireAdminElevation } from "@/server/services/admin-elevation-service";
import { requireSession } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/authorization";
import { getModerationAppealCase, resolveModerationAppeal } from "@/server/services/appeal-service";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN", "MODERATOR"]);
  const { id } = await context.params;
  return ok({ appeal: await getModerationAppealCase(session, id) }, { headers: { "cache-control": "private, no-store" } });
});

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "APPEAL_RESOLVE");
  const { id } = await context.params;
  const input = await parseJson(request, appealResolutionSchema);
  return ok({ appeal: await resolveModerationAppeal(credential, id, input) }, { headers: { "cache-control": "private, no-store" } });
});
