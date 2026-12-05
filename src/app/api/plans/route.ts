import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { getPublicPlanCatalog } from "@/server/services/plan-catalog-service";
import { parsePlanCurrency } from "@/server/services/plan-catalog-request";

export const GET = apiRoute(async (request) => ok(
  await getPublicPlanCatalog(parsePlanCurrency(request.nextUrl.searchParams)),
  { headers: { "Cache-Control": "no-store" } },
));
