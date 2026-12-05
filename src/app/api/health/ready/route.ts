import { checkReadiness } from "@/lib/health/readiness";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";

export const GET = apiRoute(async () => {
  const readiness = await checkReadiness();
  return ok(
    {
      status: readiness.ready ? "ready" : "not_ready",
      releaseVersion: readiness.releaseVersion,
      checks: readiness.checks,
    },
    {
      status: readiness.ready ? 200 : 503,
      headers: { "Cache-Control": "no-store, max-age=0" },
    },
  );
});
