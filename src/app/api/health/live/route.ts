import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";

export const GET = apiRoute(async () => ok(
  {
    status: "alive",
    timestamp: new Date().toISOString(),
  },
  { headers: { "Cache-Control": "no-store, max-age=0" } },
));
