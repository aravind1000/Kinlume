import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { parseSingleImageUpload } from "@/server/services/private-media-request";
import { removeAvatar, replaceAvatar } from "@/server/services/private-media-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "profile-upload", session.userId) });
  const upload = await parseSingleImageUpload(request);
  return created({ object: await replaceAvatar(session.userId, upload) });
});

export const DELETE = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "profile-upload", session.userId) });
  return ok(await removeAvatar(session.userId));
});
