import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { constellationNotesSchema } from "@/lib/validation/agent";
import { updateConstellationNotes } from "@/server/services/constellation-service";

export const PATCH = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id } = await context.params;
  const { sharedNotes } = await parseJson(request, constellationNotesSchema);
  return ok({ constellation: await updateConstellationNotes(session.userId, id, sharedNotes) });
});
