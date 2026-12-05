import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { declineMatch } from "@/server/services/matching-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id } = await context.params;
  return ok(await declineMatch(session.userId, id));
});
