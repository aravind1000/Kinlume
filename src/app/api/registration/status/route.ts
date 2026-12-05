import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { getRegistrationStatus } from "@/server/services/launch-access-service";

export const GET = apiRoute(async () => {
  const response = ok(await getRegistrationStatus());
  response.headers.set("Cache-Control", "no-store");
  return response;
});
