import { requireRole } from "@/lib/auth/authorization";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceSameOrigin } from "@/lib/security/request";
import { requireAdminElevation } from "@/server/services/admin-elevation-service";
import { retryFailedStorageObject } from "@/server/services/storage-operations-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "DEAD_LETTER_RETRY");
  requireRole(credential, ["ADMIN"]);
  const { id } = await context.params;
  return ok(
    { deadLetter: await retryFailedStorageObject(credential, id) },
    { headers: { "cache-control": "private, no-store" } },
  );
});
