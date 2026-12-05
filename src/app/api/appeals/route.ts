import { apiRoute } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { getSession, requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey, rateLimitSubjectKey } from "@/lib/security/rate-limit";
import { appealSubmissionSchema } from "@/lib/validation/moderation";
import { listMemberAppeals, submitModerationAppeal } from "@/server/services/appeal-service";

const privateNoStore = { "cache-control": "private, no-store" } as const;

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  return ok({ appeals: await listMemberAppeals(session.userId) }, { headers: privateNoStore });
});

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await getSession(request);
  const input = await parseJson(request, appealSubmissionSchema);
  await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "appeal-submit", session?.userId) });
  if (input.token) {
    await enforceRateLimit({ limit: 5, windowMs: 60 * 60_000, key: rateLimitSubjectKey("appeal-token", input.token) });
  }
  const appeal = await submitModerationAppeal({
    token: input.token,
    actionId: input.actionId,
    appellantId: session?.userId ?? null,
    reason: input.reason,
  });
  const response = created({ appeal });
  response.headers.set("cache-control", privateNoStore["cache-control"]);
  return response;
});
