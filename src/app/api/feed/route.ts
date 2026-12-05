import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { ApiError } from "@/lib/http/errors";
import { requireSession } from "@/lib/auth/session";
import { signalFeedQuerySchema } from "@/lib/validation/feed";
import { listSignalFeed } from "@/server/services/feed-service";
export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const query = signalFeedQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) throw new ApiError(422, "VALIDATION_ERROR", "Invalid Signals filters", query.error.flatten());
  return ok(await listSignalFeed(session.userId, query.data));
});
