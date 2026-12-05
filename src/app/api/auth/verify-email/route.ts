import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { parseJson, enforceSameOrigin } from "@/lib/security/request";
import { verifyEmailSchema } from "@/lib/validation/auth";
import { verifyEmail } from "@/server/services/auth-service";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const { token } = await parseJson(request, verifyEmailSchema);
  await verifyEmail(token);
  return ok({ verified: true });
});
