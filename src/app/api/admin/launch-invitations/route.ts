import { requireRole } from "@/lib/auth/authorization";
import { requireSession } from "@/lib/auth/session";
import { badRequest } from "@/lib/http/errors";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { boundedInt, enforceSameOrigin, parseJson } from "@/lib/security/request";
import { createLaunchInvitationSchema, revokeLaunchInvitationSchema } from "@/lib/validation/launch-access";
import {
  createLaunchInvitation,
  listLaunchInvitations,
  revokeLaunchInvitation,
} from "@/server/services/launch-access-service";
import { requireAdminElevation } from "@/server/services/admin-elevation-service";

const privateNoStoreHeaders = { "cache-control": "private, no-store" } as const;

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  requireRole(session, ["ADMIN"]);
  await enforceRateLimit({
    limit: 120,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "admin-launch-invitation-read", session.userId),
  });
  const rawCohortId = request.nextUrl.searchParams.get("cohortId");
  const cohortId = rawCohortId?.trim() || undefined;
  if (cohortId && cohortId.length > 191) throw badRequest("Invalid cohort identifier");
  const limit = boundedInt(request.nextUrl.searchParams.get("limit"), 50, 1, 100);
  return ok(
    { invitations: await listLaunchInvitations(cohortId, limit) },
    { headers: privateNoStoreHeaders },
  );
});

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "LAUNCH_ACCESS_WRITE");
  await enforceRateLimit({
    limit: 60,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "admin-launch-invitation", credential.userId),
  });
  const input = await parseJson(request, createLaunchInvitationSchema);
  const result = await createLaunchInvitation(credential, input);
  return ok(result, { status: 201, headers: privateNoStoreHeaders });
});

export const PATCH = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const credential = await requireAdminElevation(request, "LAUNCH_ACCESS_WRITE");
  await enforceRateLimit({
    limit: 60,
    windowMs: 60 * 60_000,
    key: rateLimitKey(request, "admin-launch-invitation", credential.userId),
  });
  const input = await parseJson(request, revokeLaunchInvitationSchema);
  const invitation = await revokeLaunchInvitation(credential, input.invitationId);
  return ok({ invitation }, { headers: privateNoStoreHeaders });
});
