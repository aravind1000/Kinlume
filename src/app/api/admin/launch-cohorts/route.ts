import { requireRole } from "@/lib/auth/authorization";
import { requireSession } from "@/lib/auth/session";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { boundedInt, enforceSameOrigin, parseJson } from "@/lib/security/request";
import { closeLaunchCohortSchema, createLaunchCohortSchema } from "@/lib/validation/launch-access";
import {
  closeLaunchCohort,
  createLaunchCohort,
  listLaunchCohorts,
} from "@/server/services/launch-access-service";
import { requireAdminElevation } from "@/server/services/admin-elevation-service";

const privateNoStoreHeaders = { "cache-control": "private, no-store" } as const;

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN"]);
  await enforceRateLimit({
    limit: 120,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "admin-launch-cohort-read", session.userId),
  });
  const limit = boundedInt(request.nextUrl.searchParams.get("limit"), 50, 1, 100);
  return ok(
    { cohorts: await listLaunchCohorts(limit) },
    { headers: privateNoStoreHeaders },
  );
});

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "LAUNCH_ACCESS_WRITE");
  await enforceRateLimit({
    limit: 60,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "admin-launch-cohort", credential.userId),
  });
  const input = await parseJson(request, createLaunchCohortSchema);
  const cohort = await createLaunchCohort(credential, input);
  return ok({ cohort }, { status: 201, headers: privateNoStoreHeaders });
});

export const PATCH = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "LAUNCH_ACCESS_WRITE");
  await enforceRateLimit({
    limit: 60,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "admin-launch-cohort", credential.userId),
  });
  const input = await parseJson(request, closeLaunchCohortSchema);
  const cohort = await closeLaunchCohort(credential, input.cohortId);
  return ok({ cohort }, { headers: privateNoStoreHeaders });
});
