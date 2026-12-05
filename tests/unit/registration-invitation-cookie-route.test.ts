import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { getEnv } from "@/lib/config/env";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import {
  LAUNCH_INVITATION_COOKIE,
  LAUNCH_INVITATION_MARKER_COOKIE,
} from "@/lib/auth/launch-invitation-cookie";

const mocks = vi.hoisted(() => ({
  register: vi.fn(),
  evidence: vi.fn(),
  rateLimit: vi.fn(),
  rateLimitKey: vi.fn(),
  createToken: vi.fn(),
  persist: vi.fn(),
  setSessionCookie: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => null),
  createSessionToken: mocks.createToken,
  persistSession: mocks.persist,
  setSessionCookie: mocks.setSessionCookie,
}));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.rateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));
vi.mock("@/server/services/auth-service", () => ({ registerUser: mocks.register }));
vi.mock("@/server/services/launch-access-service", () => ({
  INVALID_LAUNCH_INVITATION_MESSAGE: "Registration is unavailable or this invitation cannot be used",
  legalRequestEvidence: mocks.evidence,
}));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from "@/app/api/auth/register/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimit.mockResolvedValue(undefined);
  mocks.rateLimitKey.mockReturnValue("registration-rate-key");
  mocks.evidence.mockReturnValue({ acceptedAt: new Date(), ipHash: null, userAgentHash: null, evidenceFormatVersion: 1, evidenceKeyVersion: 1 });
  mocks.register.mockResolvedValue({
    user: { id: "member-1", role: "USER", emailVerifiedAt: null, onboardingCompleted: false },
    verificationEmailSent: true,
  });
  mocks.createToken.mockResolvedValue("session-token");
  mocks.persist.mockResolvedValue(undefined);
});

it("consumes the captured HttpOnly invitation server-side and clears both launch cookies after success", async () => {
  const invitationCode = "I".repeat(43);
  const origin = new URL(getEnv().NEXTAUTH_URL).origin;
  const request = new NextRequest(`${origin}/api/auth/register`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      cookie: `${LAUNCH_INVITATION_COOKIE}=${invitationCode}; ${LAUNCH_INVITATION_MARKER_COOKIE}=1`,
    },
    body: JSON.stringify({
      email: "Member@Example.com",
      password: "StrongLaunch123!",
      firstName: "Member",
      lastName: "Test",
      adultConfirmed: true,
      termsVersion: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
      privacyVersion: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
    }),
  });

  const response = await POST(request, { params: Promise.resolve({}) });

  expect(response.status).toBe(201);
  expect(mocks.register).toHaveBeenCalledWith(
    expect.objectContaining({ email: "member@example.com", invitationCode }),
    expect.any(Object),
  );
  const setCookie = response.headers.get("set-cookie") ?? "";
  expect(setCookie).toContain(`${LAUNCH_INVITATION_COOKIE}=`);
  expect(setCookie).toContain(`${LAUNCH_INVITATION_MARKER_COOKIE}=`);
  expect(setCookie).not.toContain(invitationCode);
});

it("normalizes a malformed explicit invitation to the generic unusable-invitation envelope", async () => {
  const origin = new URL(getEnv().NEXTAUTH_URL).origin;
  const request = new NextRequest(`${origin}/api/auth/register`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({
      email: "member@example.com",
      password: "StrongLaunch123!",
      firstName: "Member",
      lastName: "Test",
      adultConfirmed: true,
      termsVersion: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
      privacyVersion: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
      invitationCode: "malformed",
    }),
  });

  const response = await POST(request, { params: Promise.resolve({}) });
  expect(response.status).toBe(400);
  await expect(response.json()).resolves.toMatchObject({
    error: {
      code: "BAD_REQUEST",
      message: "Registration is unavailable or this invitation cannot be used",
    },
  });
  expect(mocks.register).not.toHaveBeenCalled();
});
