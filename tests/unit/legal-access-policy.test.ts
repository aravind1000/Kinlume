import { describe, expect, it } from "vitest";
import {
  getRequiredMemberPath,
  isOnboardingPendingRequestAllowed,
  isPendingLegalRequestAllowed,
  isUnverifiedRequestAllowed,
} from "@/lib/auth/access-policy";
import { isLegalAcceptanceRequired, NexusApiError } from "@/components/nexus/api-client";

const currentMember = {
  userId: "member-1",
  role: "USER" as const,
  legalAcceptanceCurrent: true,
  emailVerified: true,
  onboardingCompleted: true,
};

describe("legal acceptance access policy", () => {
  it("uses the exact session-navigation precedence", () => {
    expect(getRequiredMemberPath(null)).toBe("/login");
    expect(getRequiredMemberPath({ ...currentMember, legalAcceptanceCurrent: false, emailVerified: false, onboardingCompleted: false })).toBe("/legal-acceptance");
    expect(getRequiredMemberPath({ ...currentMember, emailVerified: false, onboardingCompleted: false })).toBe("/verify-email");
    expect(getRequiredMemberPath({ ...currentMember, onboardingCompleted: false })).toBe("/onboarding");
    expect(getRequiredMemberPath(currentMember)).toBeNull();
  });

  it.each([
    ["POST", "/api/legal/accept"],
    ["GET", "/api/legal/documents"],
    ["GET", "/api/registration/status"],
    ["GET", "/api/auth/session"],
    ["POST", "/api/auth/logout"],
    ["POST", "/api/me/password"],
    ["POST", "/api/me/export"],
    ["DELETE", "/api/me/delete"],
  ])("permits pending-legal exit or acceptance route %s %s", (method, pathname) => {
    expect(isPendingLegalRequestAllowed(method, pathname)).toBe(true);
  });

  it.each([
    ["POST", "/api/onboarding"],
    ["GET", "/api/me"],
    ["PATCH", "/api/me"],
    ["POST", "/api/billing/checkout"],
    ["GET", "/api/admin/users"],
    ["POST", "/api/agent/query"],
    ["GET", "/api/discover"],
    ["POST", "/api/auth/register"],
    ["GET", "/api/me/export"],
    ["DELETE", "/api/me/password"],
    ["POST", "/api/legal/accept/extra"],
  ])("denies pending-legal product or wrong-method route %s %s", (method, pathname) => {
    expect(isPendingLegalRequestAllowed(method, pathname)).toBe(false);
  });

  it("recognizes only the public legal-acceptance error code", () => {
    expect(isLegalAcceptanceRequired(new NexusApiError("Accept current terms", 403, "LEGAL_ACCEPTANCE_REQUIRED"))).toBe(true);
    expect(isLegalAcceptanceRequired(new NexusApiError("LEGAL_ACCEPTANCE_REQUIRED", 403, "FORBIDDEN"))).toBe(false);
    expect(isLegalAcceptanceRequired({ code: "LEGAL_ACCEPTANCE_REQUIRED", status: 403 })).toBe(false);
  });

  it.each([
    ["GET", "/api/auth/session"],
    ["POST", "/api/auth/logout"],
    ["POST", "/api/auth/resend-verification"],
    ["POST", "/api/auth/verify-email"],
    ["POST", "/api/auth/forgot-password"],
    ["POST", "/api/auth/reset-password"],
    ["POST", "/api/me/password"],
    ["POST", "/api/me/export"],
    ["DELETE", "/api/me/delete"],
    ["GET", "/api/legal/documents"],
    ["GET", "/api/registration/status"],
    ["GET", "/api/plans"],
  ])("permits only an exact unverified recovery or verification route: %s %s", (method, pathname) => {
    expect(isUnverifiedRequestAllowed(method, pathname)).toBe(true);
  });

  it.each([
    ["POST", "/api/onboarding"],
    ["POST", "/api/uploads"],
    ["GET", "/api/me"],
    ["PATCH", "/api/me"],
    ["POST", "/api/uploads/extra"],
    ["GET", "/api/auth/resend-verification"],
  ])("denies unverified product or wrong-method access: %s %s", (method, pathname) => {
    expect(isUnverifiedRequestAllowed(method, pathname)).toBe(false);
  });

  it.each([
    ["POST", "/api/onboarding"],
    ["POST", "/api/uploads"],
    ["GET", "/api/auth/session"],
    ["POST", "/api/me/export"],
  ])("permits exact onboarding, recovery, or exit access while onboarding is incomplete: %s %s", (method, pathname) => {
    expect(isOnboardingPendingRequestAllowed(method, pathname)).toBe(true);
  });

  it.each([
    ["GET", "/api/onboarding"],
    ["GET", "/api/uploads"],
    ["GET", "/api/me"],
    ["POST", "/api/discover"],
  ])("denies incomplete-onboarding product or wrong-method access: %s %s", (method, pathname) => {
    expect(isOnboardingPendingRequestAllowed(method, pathname)).toBe(false);
  });
});
