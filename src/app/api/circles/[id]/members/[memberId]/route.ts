import { z } from "zod";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { reviewCircleMembership } from "@/server/services/circle-membership-service";

export const PATCH = apiRoute<{ id: string; memberId: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request); const { id, memberId } = await context.params;
  const { approve } = await parseJson(request, z.object({ approve: z.boolean() }).strict());
  return ok({ member: await reviewCircleMembership(session.userId, id, memberId, approve) });
});
