import { OpportunityType } from "@prisma/client";
import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { boundedInt, enforceSameOrigin, parseJson } from "@/lib/security/request";
import { opportunityCreateSchema } from "@/lib/validation/opportunities";
import { createOpportunity, listOpportunities } from "@/server/services/opportunity-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const typeValue = request.nextUrl.searchParams.get("type");
  const type = typeValue && Object.values(OpportunityType).includes(typeValue as OpportunityType) ? typeValue as OpportunityType : undefined;
  const remoteValue = request.nextUrl.searchParams.get("remote");
  const view = request.nextUrl.searchParams.get("view");
  return ok(await listOpportunities(session.userId, {
    type,
    view: view === "mine" || view === "applied" || view === "saved" ? view : "all",
    q: request.nextUrl.searchParams.get("q") ?? undefined,
    remote: remoteValue === null ? undefined : remoteValue === "true",
    limit: boundedInt(request.nextUrl.searchParams.get("limit"), 20, 1, 50),
    cursor: request.nextUrl.searchParams.get("cursor") ?? undefined,
  }));
});

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "opportunity-create", session.userId) });
  const input = await parseJson(request, opportunityCreateSchema);
  return created({ opportunity: await createOpportunity(session.userId, input) });
});
