import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/authorization";
import { listModerationAppeals } from "@/server/services/appeal-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN", "MODERATOR"]);
  return ok({ appeals: await listModerationAppeals() }, { headers: { "cache-control": "private, no-store" } });
});
