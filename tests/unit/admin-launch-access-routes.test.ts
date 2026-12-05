import { NextRequest } from "next/server";
import { getEnv } from "@/lib/config/env";
import { ApiError } from "@/lib/http/errors";

type AdminSession = {
  userId: string;
  role: "ADMIN" | "MODERATOR";
  legalAcceptanceCurrent: boolean;
  emailVerified: boolean;
  onboardingCompleted: boolean;
};

const mocks = vi.hoisted(() => ({
  session: null as AdminSession | null,
  enforceRateLimit: vi.fn(),
  rateLimitKey: vi.fn(),
  createCohort: vi.fn(),
  listCohorts: vi.fn(),
  closeCohort: vi.fn(),
  createInvitation: vi.fn(),
  listInvitations: vi.fn(),
  revokeInvitation: vi.fn(),
  elevation: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session),
  requireSession: vi.fn(async () => mocks.session),
}));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));
vi.mock("@/server/services/admin-elevation-service", () => ({
  requireAdminElevation: mocks.elevation,
}));
vi.mock("@/server/services/launch-access-service", () => ({
  createLaunchCohort: mocks.createCohort,
  listLaunchCohorts: mocks.listCohorts,
  closeLaunchCohort: mocks.closeCohort,
  createLaunchInvitation: mocks.createInvitation,
  listLaunchInvitations: mocks.listInvitations,
  revokeLaunchInvitation: mocks.revokeInvitation,
}));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET as listCohorts, PATCH as closeCohort, POST as createCohort } from "@/app/api/admin/launch-cohorts/route";
import { GET as listInvitations, PATCH as revokeInvitation, POST as createInvitation } from "@/app/api/admin/launch-invitations/route";

const origin = new URL(getEnv().NEXTAUTH_URL).origin;
const cohort = {
  id: "cohort-1",
  name: "Founding cohort",
  capacity: 50,
  usedCount: 0,
  startsAt: new Date("2026-09-29T00:00:00.000Z"),
  endsAt: null,
  closedAt: null,
  createdAt: new Date("2026-09-29T00:00:00.000Z"),
  status: "ACTIVE",
};
const invitation = {
  id: "invitation-1",
  cohortId: "cohort-1",
  emailBound: true,
  expiresAt: null,
  revokedAt: null,
  maxUses: 1,
  usedCount: 0,
  createdAt: new Date("2026-09-29T00:00:00.000Z"),
  status: "ACTIVE",
};

function jsonRequest(pathname: string, method: "POST" | "PATCH", body: object, includeOrigin = true) {
  return new NextRequest(`${origin}${pathname}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(includeOrigin ? { origin } : {}),
    },
    body: JSON.stringify(body),
  });
}

const context = { params: Promise.resolve({}) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session = {
    userId: "admin-1",
    role: "ADMIN",
    legalAcceptanceCurrent: true,
    emailVerified: true,
    onboardingCompleted: true,
  };
  mocks.rateLimitKey.mockImplementation((_request: Request, scope: string, userId?: string) => `${scope}:${userId}`);
  mocks.enforceRateLimit.mockResolvedValue(undefined);
  mocks.elevation.mockResolvedValue({
    tokenHash: "a".repeat(64),
    sessionId: "session-admin-1",
    userId: "admin-1",
    role: "ADMIN",
    requiredScope: "LAUNCH_ACCESS_WRITE",
  });
  mocks.createCohort.mockResolvedValue(cohort);
  mocks.listCohorts.mockResolvedValue([cohort]);
  mocks.closeCohort.mockResolvedValue({ ...cohort, closedAt: new Date("2026-09-29T12:00:00.000Z"), status: "CLOSED" });
  mocks.createInvitation.mockResolvedValue({ code: "A".repeat(43), invitation });
  mocks.listInvitations.mockResolvedValue([invitation]);
  mocks.revokeInvitation.mockResolvedValue({ ...invitation, revokedAt: new Date("2026-09-29T12:00:00.000Z"), status: "REVOKED" });
});

it("allows only ADMIN members to list redacted cohorts and invitations", async () => {
  const cohorts = await listCohorts(new NextRequest(`${origin}/api/admin/launch-cohorts?limit=25`), context);
  expect(cohorts.status).toBe(200);
  expect(await cohorts.json()).toEqual({ data: { cohorts: [JSON.parse(JSON.stringify(cohort))] } });

  const invitations = await listInvitations(new NextRequest(`${origin}/api/admin/launch-invitations?cohortId=cohort-1&limit=25`), context);
  expect(invitations.status).toBe(200);
  expect(mocks.listInvitations).toHaveBeenCalledWith("cohort-1", 25);
  expect(JSON.stringify(await invitations.json())).not.toMatch(/codeHash|emailHash|A{43}/);

  mocks.session = { ...mocks.session!, role: "MODERATOR" };
  expect((await listCohorts(new NextRequest(`${origin}/api/admin/launch-cohorts`), context)).status).toBe(403);
  expect((await listInvitations(new NextRequest(`${origin}/api/admin/launch-invitations`), context)).status).toBe(403);
});

it("rate-limits launch administration reads by administrator before querying", async () => {
  mocks.enforceRateLimit.mockRejectedValueOnce(new ApiError(429, "RATE_LIMITED", "Too many requests"));
  const cohorts = await listCohorts(new NextRequest(`${origin}/api/admin/launch-cohorts`), context);
  expect(cohorts.status).toBe(429);
  expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
    limit: 120,
    windowMs: 60 * 60_000,
    key: "admin-launch-cohort-read:admin-1",
  });
  expect(mocks.listCohorts).not.toHaveBeenCalled();

  vi.clearAllMocks();
  mocks.session = {
    userId: "admin-1",
    role: "ADMIN",
    legalAcceptanceCurrent: true,
    emailVerified: true,
    onboardingCompleted: true,
  };
  mocks.rateLimitKey.mockImplementation((_request: Request, scope: string, userId?: string) => `${scope}:${userId}`);
  mocks.enforceRateLimit.mockRejectedValueOnce(new ApiError(429, "RATE_LIMITED", "Too many requests"));
  const invitations = await listInvitations(new NextRequest(`${origin}/api/admin/launch-invitations`), context);
  expect(invitations.status).toBe(429);
  expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
    limit: 120,
    windowMs: 60 * 60_000,
    key: "admin-launch-invitation-read:admin-1",
  });
  expect(mocks.listInvitations).not.toHaveBeenCalled();
});

it("creates a cohort through a same-origin user-scoped rate limit", async () => {
  const response = await createCohort(jsonRequest("/api/admin/launch-cohorts", "POST", {
    name: "Founding cohort",
    capacity: 50,
    startsAt: "2026-09-29T00:00:00.000Z",
  }), context);
  expect(response.status).toBe(201);
  expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
    limit: 60,
    windowMs: 60 * 60_000,
    key: "admin-launch-cohort:admin-1",
  });
  expect(mocks.createCohort).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin-1", requiredScope: "LAUNCH_ACCESS_WRITE" }), {
    name: "Founding cohort",
    capacity: 50,
    startsAt: "2026-09-29T00:00:00.000Z",
  });
});

it("returns invitation plaintext once with a private no-store creation response", async () => {
  const response = await createInvitation(jsonRequest("/api/admin/launch-invitations", "POST", {
    cohortId: "cohort-1",
    email: "bound@example.com",
  }), context);
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ data: { code: "A".repeat(43), invitation: JSON.parse(JSON.stringify(invitation)) } });
  expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
    limit: 60,
    windowMs: 60 * 60_000,
    key: "admin-launch-invitation:admin-1",
  });
});

it("closes cohorts and revokes invitations through explicit validated mutations", async () => {
  const closeResponse = await closeCohort(jsonRequest("/api/admin/launch-cohorts", "PATCH", { cohortId: "cohort-1" }), context);
  expect(closeResponse.status).toBe(200);
  expect(mocks.closeCohort).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin-1", requiredScope: "LAUNCH_ACCESS_WRITE" }), "cohort-1");

  const revokeResponse = await revokeInvitation(jsonRequest("/api/admin/launch-invitations", "PATCH", { invitationId: "invitation-1" }), context);
  expect(revokeResponse.status).toBe(200);
  expect(mocks.revokeInvitation).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin-1", requiredScope: "LAUNCH_ACCESS_WRITE" }), "invitation-1");
});

it.each([
  ["cohort create", createCohort, "/api/admin/launch-cohorts", "POST", { name: "Founding cohort", capacity: 50, startsAt: "2026-09-29T00:00:00.000Z" }, mocks.createCohort],
  ["cohort close", closeCohort, "/api/admin/launch-cohorts", "PATCH", { cohortId: "cohort-1" }, mocks.closeCohort],
  ["invitation create", createInvitation, "/api/admin/launch-invitations", "POST", { cohortId: "cohort-1" }, mocks.createInvitation],
  ["invitation revoke", revokeInvitation, "/api/admin/launch-invitations", "PATCH", { invitationId: "invitation-1" }, mocks.revokeInvitation],
] as const)("rejects cross-origin %s before throttling or mutation", async (_name, handler, pathname, method, body, service) => {
  const response = await handler(jsonRequest(pathname, method, body, false), context);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "BAD_REQUEST" } });
  expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
});

it.each([
  ["cohort create", createCohort, "/api/admin/launch-cohorts", "POST", { name: "Founding cohort", capacity: 50, startsAt: "2026-09-29T00:00:00.000Z" }, mocks.createCohort],
  ["cohort close", closeCohort, "/api/admin/launch-cohorts", "PATCH", { cohortId: "cohort-1" }, mocks.closeCohort],
  ["invitation create", createInvitation, "/api/admin/launch-invitations", "POST", { cohortId: "cohort-1" }, mocks.createInvitation],
  ["invitation revoke", revokeInvitation, "/api/admin/launch-invitations", "PATCH", { invitationId: "invitation-1" }, mocks.revokeInvitation],
] as const)("rate-limits %s before the service", async (_name, handler, pathname, method, body, service) => {
  mocks.enforceRateLimit.mockRejectedValueOnce(new ApiError(429, "RATE_LIMITED", "Too many requests"));
  const response = await handler(jsonRequest(pathname, method, body), context);
  expect(response.status).toBe(429);
  expect(service).not.toHaveBeenCalled();
});
