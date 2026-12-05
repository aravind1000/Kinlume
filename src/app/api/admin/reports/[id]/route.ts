import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { adminReportActionSchema } from "@/lib/validation/moderation";
import { requireAdminElevation } from "@/server/services/admin-elevation-service";
import { applyReportModerationDecision } from "@/server/services/moderation-admin-service";

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "MODERATION_WRITE");
  const { id } = await context.params;
  const input = await parseJson(request, adminReportActionSchema);
  return ok({ report: await applyReportModerationDecision(credential, id, input) });
});
