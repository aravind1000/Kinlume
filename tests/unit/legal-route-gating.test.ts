import { NextRequest } from "next/server";

type RouteSession = {
  userId: string;
  role: "USER";
  legalAcceptanceCurrent: boolean;
  emailVerified: boolean;
  onboardingCompleted: boolean;
};

const auth = vi.hoisted(() => ({
  session: null as RouteSession | null,
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => auth.session),
}));

vi.mock("@/lib/logging/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { apiRoute } from "@/lib/http/route";

const handler = vi.fn(async () => Response.json({ ok: true }));
const guarded = apiRoute(handler);

function request(method: string, pathname: string) {
  return guarded(new NextRequest(`http://localhost:3000${pathname}`, {
    method,
    headers: ["GET", "HEAD", "OPTIONS"].includes(method)
      ? undefined
      : { origin: "http://localhost:3000" },
  }), {
    params: Promise.resolve({}),
  });
}

beforeEach(() => {
  handler.mockClear();
  auth.session = {
    userId: "member-1",
    role: "USER",
    legalAcceptanceCurrent: false,
    emailVerified: false,
    onboardingCompleted: false,
  };
});

describe.each([
  { legalAcceptanceCurrent: false, emailVerified: false, onboardingCompleted: false },
  { legalAcceptanceCurrent: true, emailVerified: false, onboardingCompleted: false },
  { legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: false },
])("public authentication with an incomplete existing session: %o", (state) => {
  it.each([
    "/api/auth/login",
    "/api/auth/register",
    "/api/auth/forgot-password",
    "/api/auth/reset-password",
    "/api/auth/verify-email",
  ])("lets the credential or token handler decide POST %s", async (pathname) => {
    auth.session = { ...auth.session!, ...state };

    const response = await request("POST", pathname);

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });
});

it("preserves credential-handler rejection when an existing session needs legal acceptance", async () => {
  handler.mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 }));

  const response = await request("POST", "/api/auth/login");

  expect(response.status).toBe(401);
  await expect(response.json()).resolves.toMatchObject({ error: { code: "UNAUTHENTICATED" } });
  expect(handler).toHaveBeenCalledOnce();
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
])("keeps the pending-legal escape route reachable: %s %s", async (method, pathname) => {
  const response = await request(method, pathname);
  expect(response.status).toBe(200);
});

it.each([
  ["GET", "/api/me"],
  ["PATCH", "/api/me"],
  ["POST", "/api/onboarding"],
  ["POST", "/api/billing/checkout"],
  ["GET", "/api/discover"],
  ["GET", "/api/admin/users"],
  ["POST", "/api/agent/query"],
  ["GET", "/api/me/export"],
  ["DELETE", "/api/me/password"],
  ["GET", "/api/auth/login"],
  ["POST", "/api/auth/login/extra"],
  ["POST", "/api/auth/register/extra"],
  ["POST", "/api/auth/resend-verification"],
  ["DELETE", "/api/uploads"],
])("denies pending-legal product access and wrong methods: %s %s", async (method, pathname) => {
  const response = await request(method, pathname);
  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toMatchObject({
    error: { code: "LEGAL_ACCEPTANCE_REQUIRED" },
  });
});

it("applies legal gating before email verification and onboarding", async () => {
  const response = await request("GET", "/api/me");
  await expect(response.json()).resolves.toMatchObject({
    error: { code: "LEGAL_ACCEPTANCE_REQUIRED" },
  });
});

it("preserves verification then onboarding gating after legal acceptance is current", async () => {
  auth.session = { ...auth.session!, legalAcceptanceCurrent: true };
  const unverified = await request("GET", "/api/discover");
  await expect(unverified.json()).resolves.toMatchObject({
    error: { code: "EMAIL_VERIFICATION_REQUIRED" },
  });

  auth.session = { ...auth.session, emailVerified: true };
  const incomplete = await request("GET", "/api/discover");
  await expect(incomplete.json()).resolves.toMatchObject({
    error: { code: "FORBIDDEN" },
  });
});

it("allows only verification and recovery APIs for an unverified current member", async () => {
  auth.session = { ...auth.session!, legalAcceptanceCurrent: true };
  expect((await request("POST", "/api/auth/resend-verification")).status).toBe(200);
  expect((await request("POST", "/api/auth/verify-email")).status).toBe(200);
  expect((await request("POST", "/api/onboarding")).status).toBe(403);
  expect((await request("POST", "/api/uploads")).status).toBe(403);
  expect((await request("DELETE", "/api/uploads")).status).toBe(403);
  expect((await request("GET", "/api/me")).status).toBe(403);
});

it("allows exact onboarding submission and own-photo upload/removal only after verification", async () => {
  auth.session = { ...auth.session!, legalAcceptanceCurrent: true, emailVerified: true };
  expect((await request("POST", "/api/onboarding")).status).toBe(200);
  expect((await request("POST", "/api/uploads")).status).toBe(200);
  expect((await request("DELETE", "/api/uploads")).status).toBe(200);
  expect((await request("GET", "/api/uploads")).status).toBe(403);
  expect((await request("DELETE", "/api/uploads/another-member")).status).toBe(403);
  expect((await request("GET", "/api/me")).status).toBe(403);
});
