import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceSameOrigin } from "@/lib/security/request";
import { clearSessionCookie, revokeSession } from "@/lib/auth/session";
import { clearAdminElevationCookie } from "@/server/services/admin-elevation-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await revokeSession(request);
  const response = ok({ loggedOut: true });
  clearSessionCookie(response);
  clearAdminElevationCookie(response);
  return response;
});
