import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { listPasskeys } from "@/server/services/passkey-service";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const response = ok({ passkeys: await listPasskeys(session.userId) });
  response.headers.set("cache-control", "private, no-store");
  return response;
});
