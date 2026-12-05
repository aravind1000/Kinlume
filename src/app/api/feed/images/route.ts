import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { created } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { enforceSameOrigin } from "@/lib/security/request";
import { stageFeedImage } from "@/server/services/feed-media-service";
import { parseSingleImageUpload } from "@/server/services/private-media-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 20, windowMs: 60 * 60_000, key: rateLimitKey(request, "feed-image-upload", session.userId) });
  return created({ image: await stageFeedImage(session.userId, await parseSingleImageUpload(request)) });
});
