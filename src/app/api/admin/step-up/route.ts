import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/authorization";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { adminStepUpSchema } from "@/lib/validation/moderation";
import { createAdminElevation, setAdminElevationCookie } from "@/server/services/admin-elevation-service";

const privateNoStore = { "cache-control": "private, no-store" } as const;

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  requireRole(session, ["ADMIN", "MODERATOR"]);
  await enforceRateLimit({ limit: 8, windowMs: 15 * 60_000, key: rateLimitKey(request, "admin-step-up-ip") });
  await enforceRateLimit({ limit: 8, windowMs: 15 * 60_000, key: rateLimitKey(request, "admin-step-up-account", session.userId) });
  const input = await parseJson(request, adminStepUpSchema);
  const elevation = await createAdminElevation(session, input.password, input.scopes);
  const response = ok({ expiresAt: elevation.expiresAt, scopes: elevation.scopes }, { headers: privateNoStore });
  setAdminElevationCookie(response, elevation.token);
  return response;
});
