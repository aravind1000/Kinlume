import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { getSession } from "@/lib/auth/session";
import { getOwnProfile } from "@/server/services/profile-service";

export const GET = apiRoute(async (request) => {
  const session = await getSession(request);
  if (!session) return ok({ authenticated: false, user: null });
  const profile = await getOwnProfile(session.userId);
  return ok({
    authenticated: true,
    user: { ...profile, legalAcceptanceCurrent: session.legalAcceptanceCurrent },
  });
});
