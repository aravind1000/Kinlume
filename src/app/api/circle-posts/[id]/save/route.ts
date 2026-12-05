import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { circleDiscussionSaveSchema } from "@/lib/validation/community";
import { setDiscussionSaved } from "@/server/services/circle-discussion-service";
export const PUT = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request); const session = await requireSession(request);
  await enforceRateLimit({ limit: 120, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-save", session.userId) });
  const { id } = await context.params; const { saved } = await parseJson(request, circleDiscussionSaveSchema);
  return ok(await setDiscussionSaved(session.userId, id, saved));
});
