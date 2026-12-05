import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { getVisibleProfile } from "@/server/services/profile-service";
import { getProfileViewerContext } from "@/server/services/profile-viewer-service";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  const { id } = await context.params;
  const user = await getVisibleProfile(session.userId, id);
  const viewer = await getProfileViewerContext(session.userId, id);
  return ok({ user: { ...user, viewer } });
});
