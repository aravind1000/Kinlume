import { z } from "zod";
import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { inviteCircleMember, listCircleMembers } from "@/server/services/circle-membership-service";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request); const { id } = await context.params;
  return ok({ members: await listCircleMembers(session.userId, id) });
});
export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request); const { id } = await context.params;
  await enforceRateLimit({ limit: 30, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "circle-invite", session.userId) });
  const { identifier } = await parseJson(request, z.object({ identifier: z.string().trim().min(1).max(254) }).strict());
  return created({ member: await inviteCircleMember(session.userId, id, identifier) });
});
