import { apiRoute } from "@/lib/http/route";
import { created } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { constellationTaskCreateSchema } from "@/lib/validation/agent";
import { createConstellationTask } from "@/server/services/constellation-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "constellation-task", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, constellationTaskCreateSchema);
  return created({ task: await createConstellationTask(session.userId, id, input) });
});
