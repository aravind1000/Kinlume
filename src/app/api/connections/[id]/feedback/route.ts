import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { feedbackSchema } from "@/lib/validation/connections";
import { submitConnectionFeedback } from "@/server/services/connection-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "connection-feedback", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, feedbackSchema);
  const feedback = await submitConnectionFeedback(session.userId, id, input);
  return ok({ feedback: { rating: feedback.rating, reason: feedback.reason } });
});
