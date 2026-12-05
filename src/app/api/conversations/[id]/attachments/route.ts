import { apiRoute } from "@/lib/http/route";
import { created } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { parseSingleMessageUpload } from "@/server/services/private-media-request";
import { stageConversationAttachment } from "@/server/services/private-media-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id } = await context.params;
  await enforceRateLimit({ limit: 20, windowMs: 60 * 60_000, key: rateLimitKey(request, `conversation-image:${id}`, session.userId) });
  const upload = await parseSingleMessageUpload(request);
  return created({ attachment: await stageConversationAttachment(session.userId, id, upload) });
});
