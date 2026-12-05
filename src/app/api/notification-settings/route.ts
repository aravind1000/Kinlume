import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { notificationPreferencePatchSchema } from "@/lib/validation/account";
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from "@/server/services/notification-preference-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 120, windowMs: 60 * 60_000, key: rateLimitKey(request, "notification-preference-read", session.userId) });
  return ok(
    { settings: await getNotificationPreferences(session.userId) },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});

export const PATCH = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 60 * 60_000, key: rateLimitKey(request, "notification-preference-write", session.userId) });
  const input = await parseJson(request, notificationPreferencePatchSchema);
  return ok(
    { settings: await updateNotificationPreferences(session.userId, input) },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});
