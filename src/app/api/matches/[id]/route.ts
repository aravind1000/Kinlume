import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { viewMatch } from "@/server/services/matching-service";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  const { id } = await context.params;
  return ok({ match: await viewMatch(session.userId, id) });
});
