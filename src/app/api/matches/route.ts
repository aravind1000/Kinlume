import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { requireOnboarding } from "@/lib/auth/authorization";
import { boundedInt } from "@/lib/security/request";
import { listSavedMatches, showMatches } from "@/server/services/matching-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireOnboarding(session);
  const limit = boundedInt(request.nextUrl.searchParams.get("limit"), 20, 1, 50);
  return ok(await (request.nextUrl.searchParams.get("view") === "saved" ? listSavedMatches(session.userId, limit) : showMatches(session.userId, limit)));
});
