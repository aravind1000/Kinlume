import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { adminUserActionSchema } from "@/lib/validation/moderation";
import { requireAdminElevation } from "@/server/services/admin-elevation-service";
import { applyUserModerationAction } from "@/server/services/moderation-admin-service";

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "MODERATION_WRITE");
  const { id } = await context.params;
  const input = await parseJson(request, adminUserActionSchema);
  return ok({ action: await applyUserModerationAction(credential, id, input) });
});
