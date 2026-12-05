import { apiRoute, type RouteHandler } from "@/lib/http/route";
import { created, ok } from "@/lib/http/responses";
import { ApiError } from "@/lib/http/errors";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { blockSchema } from "@/lib/validation/moderation";
import { blockedAccountsQuerySchema, unblockAccountSchema } from "@/lib/validation/blocked-accounts";
import { blockUser, unblockUser } from "@/server/services/moderation-service";
import { listBlockedAccounts, unblockAccountById } from "@/server/services/blocked-account-service";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

function privateRoute(handler: RouteHandler): RouteHandler {
  const route = apiRoute(handler);
  return async (request, context) => {
    const response = await route(request, context);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  };
}

export const GET = privateRoute(async (request) => {
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "blocks-list", session.userId) });
  const params = request.nextUrl.searchParams;
  const parsed = blockedAccountsQuerySchema.safeParse(Object.fromEntries(params));
  if (!parsed.success || [...params.keys()].some((key) => params.getAll(key).length !== 1)) {
    throw new ApiError(422, "VALIDATION_ERROR", "Invalid blocked accounts query");
  }
  return ok(await listBlockedAccounts(session.userId, parsed.data));
});

export const POST = privateRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 30, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "blocks", session.userId) });
  const input = await parseJson(request, blockSchema);
  return created({ block: await blockUser(session.userId, input.userId, input.reason) });
});

export const DELETE = privateRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 60, windowMs: 60_000, key: rateLimitKey(request, "blocks-unblock", session.userId) });
  const input = await parseJson(request, unblockAccountSchema);
  return ok("blockId" in input
    ? await unblockAccountById(session.userId, input.blockId)
    : await unblockUser(session.userId, input.userId));
});
