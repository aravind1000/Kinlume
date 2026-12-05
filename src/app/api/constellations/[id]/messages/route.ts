import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { boundedInt, enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { constellationMessageSchema } from "@/lib/validation/agent";
import { listConstellationMessages, postConstellationMessage } from "@/server/services/constellation-service";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  const { id } = await context.params;
  return ok({ messages: await listConstellationMessages(session.userId, id, boundedInt(request.nextUrl.searchParams.get("limit"), 50, 1, 100)) });
});

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 40, windowMs: 60_000, key: rateLimitKey(request, "constellation-message", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, constellationMessageSchema);
  return created({ message: await postConstellationMessage(session.userId, id, input) });
});
