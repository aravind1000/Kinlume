import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { constellationTaskUpdateSchema } from "@/lib/validation/agent";
import { updateConstellationTask } from "@/server/services/constellation-service";

export const PATCH = apiRoute<{ id: string; taskId: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id, taskId } = await context.params;
  const input = await parseJson(request, constellationTaskUpdateSchema);
  return ok({ task: await updateConstellationTask(session.userId, id, taskId, input) });
});
