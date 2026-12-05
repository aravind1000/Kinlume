import { z } from "zod";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { respondCircleInvitation } from "@/server/services/circle-membership-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request); const { id } = await context.params;
  const { accept } = await parseJson(request, z.object({ accept: z.boolean() }).strict());
  return ok({ member: await respondCircleInvitation(session.userId, id, accept) });
});
