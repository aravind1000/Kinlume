import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireOnboarding } from "@/lib/auth/authorization";
import { requireSession } from "@/lib/auth/session";
import { boundedInt } from "@/lib/security/request";
import { showMatches } from "@/server/services/matching-service";
import { prisma } from "@/lib/db/prisma";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireOnboarding(session);
  const limit = boundedInt(request.nextUrl.searchParams.get("limit"), 12, 1, 50);
  const result = await showMatches(session.userId, limit);
  await prisma.analyticsEvent.create({ data: { userId: session.userId, type: "DISCOVERY_VIEWED", metadata: { view: request.nextUrl.searchParams.get("view") ?? "recommended" } } });
  return ok({ ...result, view: request.nextUrl.searchParams.get("view") ?? "recommended" });
});
