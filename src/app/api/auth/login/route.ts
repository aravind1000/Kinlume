import { apiRoute } from "@/lib/http/route";
import { ApiError } from "@/lib/http/errors";
import { ok } from "@/lib/http/responses";
import { parseJson, enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey, rateLimitSubjectKey } from "@/lib/security/rate-limit";
import { loginSchema } from "@/lib/validation/auth";
import { authenticateUser } from "@/server/services/auth-service";
import { createSessionToken, persistSession, setSessionCookie } from "@/lib/auth/session";

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  await enforceRateLimit({ limit: 8, windowMs: 15 * 60_000, key: rateLimitKey(request, "auth-login") });
  const input = await parseJson(request, loginSchema);
  let user: Awaited<ReturnType<typeof authenticateUser>>;
  try {
    user = await authenticateUser(input.email, input.password);
  } catch (error) {
    // A successful login must not consume the account's failed-password budget.
    // Otherwise ordinary multi-device use can lock a real user out and provides
    // attackers with an easy account-denial primitive. The per-IP limiter still
    // runs before the password check; this secondary limiter correlates only
    // authentication failures across IP addresses without retaining the email.
    if (error instanceof ApiError && error.code === "UNAUTHENTICATED") {
      await enforceRateLimit({
        limit: 8,
        windowMs: 15 * 60_000,
        key: rateLimitSubjectKey("auth-login-failure-account", input.email),
      });
    }
    throw error;
  }
  const token = await createSessionToken({
    userId: user.id,
    role: user.role,
    emailVerified: user.emailVerifiedAt !== null,
    onboardingCompleted: user.onboardingCompleted,
  });
  await persistSession(user.id, token);
  const response = ok({ user });
  setSessionCookie(response, token);
  return response;
});
