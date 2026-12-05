import { requireRole } from "@/lib/auth/authorization";
import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { boundedInt } from "@/lib/security/request";
import { listStorageDeadLetters } from "@/server/services/storage-operations-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN"]);
  const limit = boundedInt(request.nextUrl.searchParams.get("limit"), 50, 1, 100);
  return ok(
    { deadLetters: await listStorageDeadLetters(limit) },
    { headers: { "cache-control": "private, no-store" } },
  );
});
