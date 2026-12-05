import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { badRequest, notFound } from "@/lib/http/errors";
import { boundedInt } from "@/lib/security/request";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { globalSearch, searchGroups, type SearchGroup } from "@/server/services/search-service";
import { consumeUsage } from "@/server/services/usage-service";
import { prisma } from "@/lib/db/prisma";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const params = request.nextUrl.searchParams;
  const query = params.get("q")?.trim() ?? "";
  if (query.length < 2 || query.length > 160) throw badRequest("Search query must contain 2 to 160 characters");
  const type = params.get("type") ?? "all";
  if (type !== "all" && !searchGroups.includes(type as SearchGroup)) throw badRequest("Unknown search category");
  const pageValue = params.get("page") ?? "1";
  if (!/^\d+$/.test(pageValue) || Number(pageValue) < 1 || Number(pageValue) > 100) throw badRequest("Search page must be between 1 and 100");
  const page = Number(pageValue);
  const limit = boundedInt(params.get("limit"), 8, 1, 20);
  await enforceRateLimit({ key: `global-search:${session.userId}`, limit: 60, windowMs: 60_000 });
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { planCode: true } });
  if (!user) throw notFound("User");
  const usage = await consumeUsage(session.userId, user.planCode, "ADVANCED_SEARCH");
  const results = await globalSearch(session.userId, query, limit + 1, { type: type as "all" | SearchGroup, offset: (page - 1) * limit });
  const hasMore = page < 100 && searchGroups.some((group) => results[group].length > limit);
  return ok({
    people: results.people.slice(0, limit), opportunities: results.opportunities.slice(0, limit),
    circles: results.circles.slice(0, limit), events: results.events.slice(0, limit), projects: results.projects.slice(0, limit),
    pagination: { page, hasMore }, usage,
  });
});
