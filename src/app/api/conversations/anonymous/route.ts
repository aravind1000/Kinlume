import { apiRoute } from "@/lib/http/route";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { badRequest } from "@/lib/http/errors";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await requireSession(request);
  throw badRequest("Use the anonymous introduction request endpoint before starting a conversation");
});
