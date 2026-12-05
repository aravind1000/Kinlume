export type MemberAccessState = {
  legalAcceptanceCurrent: boolean;
  emailVerified: boolean;
  onboardingCompleted: boolean;
};

export type RequiredMemberPath = "/login" | "/legal-acceptance" | "/verify-email" | "/onboarding";

export function getRequiredMemberPath(session: MemberAccessState | null): RequiredMemberPath | null {
  if (!session) return "/login";
  if (!session.legalAcceptanceCurrent) return "/legal-acceptance";
  if (!session.emailVerified) return "/verify-email";
  if (!session.onboardingCompleted) return "/onboarding";
  return null;
}

const pendingLegalRoutes = new Set([
  "POST /api/legal/accept",
  "GET /api/legal/documents",
  "GET /api/registration/status",
  "GET /api/auth/session",
  "POST /api/auth/logout",
  "POST /api/me/password",
  "POST /api/me/export",
  "DELETE /api/me/delete",
]);

export function isPendingLegalRequestAllowed(method: string, pathname: string): boolean {
  return pendingLegalRoutes.has(`${method.toUpperCase()} ${pathname}`);
}

const unverifiedRoutes = new Set([
  "GET /api/auth/session",
  "POST /api/auth/logout",
  "POST /api/auth/resend-verification",
  "POST /api/auth/verify-email",
  "POST /api/auth/forgot-password",
  "POST /api/auth/reset-password",
  "POST /api/me/password",
  "POST /api/me/export",
  "DELETE /api/me/delete",
  "GET /api/legal/documents",
  "GET /api/registration/status",
  "GET /api/plans",
]);

export function isUnverifiedRequestAllowed(method: string, pathname: string): boolean {
  return unverifiedRoutes.has(`${method.toUpperCase()} ${pathname}`);
}

const onboardingPendingRoutes = new Set([
  "POST /api/onboarding",
  "POST /api/uploads",
  "DELETE /api/uploads",
]);

export function isOnboardingPendingRequestAllowed(method: string, pathname: string): boolean {
  const key = `${method.toUpperCase()} ${pathname}`;
  return unverifiedRoutes.has(key) || onboardingPendingRoutes.has(key);
}
