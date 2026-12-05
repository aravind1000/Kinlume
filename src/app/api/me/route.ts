import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { profilePatchSchema } from "@/lib/validation/profile";
import { getOwnProfile, updateOwnProfile } from "@/server/services/profile-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  return ok({ user: await getOwnProfile(session.userId) });
});

export const PATCH = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const input = await parseJson(request, profilePatchSchema);
  return ok({ user: await updateOwnProfile(session.userId, input) });
});
