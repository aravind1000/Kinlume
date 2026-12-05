import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { boundedInt, enforceSameOrigin, parseJson } from "@/lib/security/request";
import { messageSchema } from "@/lib/validation/messaging";
import { listMessages, sendMessage } from "@/server/services/messaging-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  const { id } = await context.params;
  return ok(await listMessages(session.userId, id, boundedInt(request.nextUrl.searchParams.get("limit"), 50, 1, 100), request.nextUrl.searchParams.get("cursor") ?? undefined, request.nextUrl.searchParams.get("q") ?? undefined));
});

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "messages", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, messageSchema);
  return created({ message: await sendMessage(session.userId, id, input) });
});
