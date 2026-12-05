import { ApiError, forbidden, legalAcceptanceRequired } from "@/lib/http/errors";
import type { SessionIdentity, SessionRole } from "./session";

export function requireRole<T extends Pick<SessionIdentity, "role">>(session: T, allowed: readonly SessionRole[]): void {
  if (!allowed.includes(session.role)) throw forbidden("This action requires elevated access");
}

export function requireCurrentLegalAcceptance<T extends Pick<SessionIdentity, "legalAcceptanceCurrent">>(session: T): void {
  if (!session.legalAcceptanceCurrent) throw legalAcceptanceRequired();
}

export function requireOnboarding<T extends Pick<SessionIdentity, "onboardingCompleted">>(session: T): void {
  if (!session.onboardingCompleted) {
    throw forbidden("Complete onboarding before using discovery features");
  }
}

export function requireVerified<T extends Pick<SessionIdentity, "emailVerified">>(session: T): void {
  if (!session.emailVerified) throw new ApiError(403, "EMAIL_VERIFICATION_REQUIRED", "Verify your email before using member network features");
}
