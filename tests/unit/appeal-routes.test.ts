import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEnv } from "@/lib/config/env";

const mocks = vi.hoisted(() => ({
  session: null as null | { sessionId: string; userId: string; role: "USER" | "MODERATOR" | "ADMIN"; legalAcceptanceCurrent: boolean; emailVerified: boolean; onboardingCompleted: boolean },
  submit: vi.fn(),
  listMember: vi.fn(),
  listAdmin: vi.fn(),
  resolve: vi.fn(),
  detail: vi.fn(),
  claim: vi.fn(),
  elevation: vi.fn(),
  rate: vi.fn(),
  key: vi.fn((_request: Request, scope: string, subject?: string) => `${scope}:${subject ?? "ip"}`),
  subjectKey: vi.fn((scope: string) => `${scope}:hashed`),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session),
  requireSession: vi.fn(async () => {
    if (!mocks.session) throw new Error("session required");
    return mocks.session;
  }),
}));
vi.mock("@/server/services/appeal-service", () => ({
  submitModerationAppeal: mocks.submit,
  listMemberAppeals: mocks.listMember,
  listModerationAppeals: mocks.listAdmin,
  resolveModerationAppeal: mocks.resolve,
  getModerationAppealCase: mocks.detail,
  claimModerationAppealCase: mocks.claim,
}));
vi.mock("@/server/services/admin-elevation-service", () => ({ requireAdminElevation: mocks.elevation }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: mocks.key, rateLimitSubjectKey: mocks.subjectKey }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET as listOwn, POST as submit } from "@/app/api/appeals/route";
import { GET as listAdmin } from "@/app/api/admin/appeals/route";
import { GET as detail, PATCH as resolve } from "@/app/api/admin/appeals/[id]/route";
import { POST as claim } from "@/app/api/admin/appeals/[id]/claim/route";

const origin = new URL(getEnv().NEXTAUTH_URL).origin;
const context = { params: Promise.resolve({}) };
const appealContext = { params: Promise.resolve({ id: "appeal_1" }) };

function jsonRequest(path: string, body: object, method: "POST" | "PATCH" = "POST") {
  return new NextRequest(`${origin}${path}`, { method, headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.submit.mockResolvedValue({ receipt: "apr_receipt", status: "OPEN" });
  mocks.listMember.mockResolvedValue([]);
  mocks.listAdmin.mockResolvedValue([]);
  mocks.resolve.mockResolvedValue({ receipt: "apr_receipt", status: "UPHELD" });
  mocks.detail.mockResolvedValue({ caseId: "appeal_1", receipt: "apr_receipt", status: "OPEN", claimed: false, claimedByYou: false });
  mocks.claim.mockResolvedValue({ caseId: "appeal_1", receipt: "apr_receipt", status: "OPEN", claimed: true, claimedByYou: true });
  mocks.elevation.mockResolvedValue({ tokenHash: "x".repeat(64), sessionId: "session_admin", userId: "admin_1", role: "ADMIN", requiredScope: "APPEAL_RESOLVE" });
});

describe("appeal routes", () => {
  it("accepts a token without a product session and never requires a user ID", async () => {
    const response = await submit(jsonRequest("/api/appeals", { token: "a".repeat(43), reason: "Please review this moderation action." }), context);
    expect(response.status).toBe(201);
    expect(mocks.submit).toHaveBeenCalledWith({ token: "a".repeat(43), actionId: undefined, appellantId: null, reason: "Please review this moderation action." });
    expect(mocks.subjectKey).toHaveBeenCalledWith("appeal-token", "a".repeat(43));
  });

  it("lists only the authenticated member's safe receipts", async () => {
    mocks.session = { sessionId: "session_1", userId: "member_1", role: "USER", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
    expect((await listOwn(new NextRequest(`${origin}/api/appeals`), context)).status).toBe(200);
    expect(mocks.listMember).toHaveBeenCalledWith("member_1");
  });

  it("requires scoped elevation to resolve but not to list the aggregate queue", async () => {
    mocks.session = { sessionId: "session_admin", userId: "admin_1", role: "ADMIN", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
    expect((await listAdmin(new NextRequest(`${origin}/api/admin/appeals`), context)).status).toBe(200);
    expect(mocks.elevation).not.toHaveBeenCalled();

    const request = jsonRequest("/api/admin/appeals/appeal_1", { decision: "UPHOLD", reason: "Independent review confirmed the action." }, "PATCH");
    const response = await resolve(request, appealContext);
    expect(response.status).toBe(200);
    expect(mocks.elevation).toHaveBeenCalledWith(request, "APPEAL_RESOLVE");
    expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin_1" }), "appeal_1", { decision: "UPHOLD", reason: "Independent review confirmed the action." });
  });

  it("supports the privacy-minimized list to detail, claim, and resolve workflow", async () => {
    mocks.session = { sessionId: "session_admin", userId: "admin_1", role: "ADMIN", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true };
    mocks.listAdmin.mockResolvedValue([{ caseId: "appeal_1", actionCategory: "SUSPEND", receipt: "apr_receipt", status: "OPEN", claimed: false }]);
    const listResponse = await listAdmin(new NextRequest(`${origin}/api/admin/appeals`), context);
    expect(await listResponse.json()).toMatchObject({ data: { appeals: [{ caseId: "appeal_1", status: "OPEN" }] } });

    const detailResponse = await detail(new NextRequest(`${origin}/api/admin/appeals/appeal_1`), appealContext);
    expect(detailResponse.status).toBe(200);
    expect(mocks.detail).toHaveBeenCalledWith(mocks.session, "appeal_1");

    const claimRequest = jsonRequest("/api/admin/appeals/appeal_1/claim", {}, "POST");
    const claimResponse = await claim(claimRequest, appealContext);
    expect(claimResponse.status).toBe(200);
    expect(mocks.claim).toHaveBeenCalledWith(mocks.session, "appeal_1");

    const resolveRequest = jsonRequest("/api/admin/appeals/appeal_1", { decision: "OVERTURN", reason: "Independent evidence supports overturning this action." }, "PATCH");
    expect((await resolve(resolveRequest, appealContext)).status).toBe(200);
    expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin_1" }), "appeal_1", {
      decision: "OVERTURN", reason: "Independent evidence supports overturning this action.",
    });
  });
});
