import { apiRoute } from "@/lib/http/route";
import { ApiError, badRequest } from "@/lib/http/errors";
import { created } from "@/lib/http/responses";
import { parseJson, enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { registerSchema } from "@/lib/validation/auth";
import { registerUser } from "@/server/services/auth-service";
import { createSessionToken, persistSession, setSessionCookie } from "@/lib/auth/session";
import {
  INVALID_LAUNCH_INVITATION_MESSAGE,
  legalRequestEvidence,
} from "@/server/services/launch-access-service";
import {
  isLaunchInvitationCode,
  LAUNCH_INVITATION_COOKIE,
  LAUNCH_INVITATION_MARKER_COOKIE,
} from "@/lib/auth/launch-invitation-cookie";

function isInvitationValidationFailure(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.code !== "VALIDATION_ERROR") return false;
  if (!error.details || typeof error.details !== "object") return false;
  const fieldErrors = Reflect.get(error.details, "fieldErrors");
  if (!fieldErrors || typeof fieldErrors !== "object") return false;
  const invitationErrors = Reflect.get(fieldErrors, "invitationCode");
  return Array.isArray(invitationErrors) && invitationErrors.length > 0;
}

async function parseRegistrationRequest(request: Request) {
  try {
    return await parseJson(request, registerSchema);
  } catch (error) {
    if (isInvitationValidationFailure(error)) throw badRequest(INVALID_LAUNCH_INVITATION_MESSAGE);
    throw error;
  }
}

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await enforceRateLimit({ limit: 5, windowMs: 15 * 60_000, key: rateLimitKey(request, "auth-register") });
  const input = await parseRegistrationRequest(request);
  const capturedInvitation = request.cookies.get(LAUNCH_INVITATION_COOKIE)?.value;
  const invitationCode = input.invitationCode ?? (isLaunchInvitationCode(capturedInvitation) ? capturedInvitation : undefined);
  const result = await registerUser({ ...input, ...(invitationCode ? { invitationCode } : {}) }, legalRequestEvidence(request));
  const token = await createSessionToken({
    userId: result.user.id,
    role: result.user.role,
    emailVerified: false,
    onboardingCompleted: false,
  });
  await persistSession(result.user.id, token);
  const response = created(result);
  setSessionCookie(response, token);
  const secure = request.nextUrl.protocol === "https:";
  response.cookies.set({ name: LAUNCH_INVITATION_COOKIE, value: "", httpOnly: true, sameSite: "strict", secure, path: "/api/auth/register", expires: new Date(0), maxAge: 0 });
  response.cookies.set({ name: LAUNCH_INVITATION_MARKER_COOKIE, value: "", httpOnly: true, sameSite: "lax", secure, path: "/", expires: new Date(0), maxAge: 0 });
  return response;
});
