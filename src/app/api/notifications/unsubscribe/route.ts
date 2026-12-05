import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import {
  enforceRateLimit,
  rateLimitKey,
  rateLimitSubjectKey,
} from "@/lib/security/rate-limit";
import { notificationUnsubscribeSchema } from "@/lib/validation/account";
import { unsubscribeNotificationEmail } from "@/server/services/notification-preference-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await enforceRateLimit({
    limit: 30,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "notification-unsubscribe"),
  });
  const { token } = await parseJson(request, notificationUnsubscribeSchema);
  await enforceRateLimit({
    limit: 5,
    windowMs: 60 * 60_000,
    key: rateLimitSubjectKey("notification-unsubscribe-token", token),
  });
  await unsubscribeNotificationEmail(token);
  return ok(
    { accepted: true },
    { headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } },
  );
});
