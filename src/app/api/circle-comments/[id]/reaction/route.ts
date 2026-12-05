import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { circleDiscussionReactionSchema } from "@/lib/validation/community";
import { setDiscussionReaction } from "@/server/services/circle-discussion-service";
export const PUT = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 120, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-reaction", session.userId) });
  const { id } = await context.params; const { active } = await parseJson(request, circleDiscussionReactionSchema);
  return ok({ reaction: await setDiscussionReaction(session.userId, "comment", id, active) });
});
