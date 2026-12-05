import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/authorization";
import { boundedInt } from "@/lib/security/request";
import { listModerationReviews } from "@/server/services/moderation-review-service";

const statuses = new Set(["OPEN", "CLAIMED", "RESOLVED", "DISMISSED"] as const);

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN", "MODERATOR"]);
  const rawStatus = request.nextUrl.searchParams.get("status");
  const status = rawStatus && statuses.has(rawStatus as "OPEN") ? rawStatus as "OPEN" | "CLAIMED" | "RESOLVED" | "DISMISSED" : undefined;
  const limit = boundedInt(request.nextUrl.searchParams.get("limit"), 50, 1, 100);
  return ok({ reviews: await listModerationReviews(session, { status, limit }) }, { headers: { "cache-control": "private, no-store" } });
});
