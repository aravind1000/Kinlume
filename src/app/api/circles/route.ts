import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { boundedInt, enforceSameOrigin, parseJson } from "@/lib/security/request";
import { circleCreateSchema } from "@/lib/validation/community";
import { createCircle, listCircles } from "@/server/services/community-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const view = request.nextUrl.searchParams.get("view");
  return ok({ circles: await listCircles(session.userId, request.nextUrl.searchParams.get("q")?.trim().slice(0, 200) || undefined, boundedInt(request.nextUrl.searchParams.get("limit"), 20, 1, 50), {
    view: view === "joined" || view === "growing" ? view : "recommended",
    category: request.nextUrl.searchParams.get("category")?.trim().slice(0, 80) || undefined,
  }) });
});
export const POST = apiRoute(async (request) => { enforceSameOrigin(request); const session = await requireSession(request); await enforceRateLimit({ limit: 5, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "circle-create", session.userId) }); const input = await parseJson(request, circleCreateSchema); return created({ circle: await createCircle(session.userId, input) }); });
