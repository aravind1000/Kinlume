import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { enforceSameOrigin } from "@/lib/security/request";
import { abandonFeedImage, readFeedImage } from "@/server/services/feed-media-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 240, windowMs: 60_000, key: rateLimitKey(request, "feed-image-read", session.userId) });
  const { id } = await context.params;
  const image = await readFeedImage(session.userId, id);
  return new Response(new Uint8Array(image.bytes).buffer as ArrayBuffer, { headers: image.headers });
});

export const DELETE = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "feed-image-abandon", session.userId) });
  const { id } = await context.params;
  return ok(await abandonFeedImage(session.userId, id));
});
