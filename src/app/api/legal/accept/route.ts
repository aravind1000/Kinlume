import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { legalAcceptanceSchema } from "@/lib/validation/auth";
import { acceptCurrentLegalDocuments, legalRequestEvidence } from "@/server/services/launch-access-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ key: rateLimitKey(request, "legal-acceptance", session.userId), limit: 10, windowMs: 60 * 60_000 });
  await parseJson(request, legalAcceptanceSchema);
  return ok(await acceptCurrentLegalDocuments(session.userId, legalRequestEvidence(request)));
});
