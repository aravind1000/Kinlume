import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEnv } from "@/lib/config/env";

const mocks = vi.hoisted(() => ({
  session: { sessionId: "session-1", userId: "moderator-1", role: "MODERATOR" as const, legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true },
  list: vi.fn(),
  detail: vi.fn(),
  claim: vi.fn(),
  decide: vi.fn(),
  elevation: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: vi.fn(async () => mocks.session), getSession: vi.fn(async () => mocks.session) }));
vi.mock("@/server/services/moderation-review-service", () => ({
  listModerationReviews: mocks.list,
  getModerationReviewCase: mocks.detail,
  claimModerationReviewCase: mocks.claim,
  decideModerationReviewCase: mocks.decide,
}));
vi.mock("@/server/services/admin-elevation-service", () => ({ requireAdminElevation: mocks.elevation }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET as listReviews } from "@/app/api/admin/moderation/reviews/route";
import { GET as getReview, PATCH as decideReview } from "@/app/api/admin/moderation/reviews/[id]/route";
import { POST as claimReview } from "@/app/api/admin/moderation/reviews/[id]/claim/route";

const origin = new URL(getEnv().NEXTAUTH_URL).origin;
const context = { params: Promise.resolve({ id: "review-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue([{ caseId: "review-1", subjectType: "MESSAGE", status: "OPEN", claimed: false }]);
  mocks.detail.mockResolvedValue({ caseId: "review-1", subjectType: "MESSAGE", status: "OPEN", evidence: null });
  mocks.claim.mockResolvedValue({ caseId: "review-1", subjectType: "MESSAGE", status: "CLAIMED", claimedByYou: true });
  mocks.decide.mockResolvedValue({ caseId: "review-1", subjectType: "MESSAGE", status: "RESOLVED" });
  mocks.elevation.mockResolvedValue({ tokenHash: "a".repeat(64), sessionId: "session-1", userId: "moderator-1", role: "MODERATOR", requiredScope: "MODERATION_WRITE" });
});

describe("moderation review routes", () => {
  it("allows role-only privacy-minimized queue/detail/claim access", async () => {
    const list = await listReviews(new NextRequest(`${origin}/api/admin/moderation/reviews?status=OPEN&limit=20`), { params: Promise.resolve({}) });
    expect(list.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(mocks.session, { status: "OPEN", limit: 20 });
    expect(mocks.elevation).not.toHaveBeenCalled();

    expect((await getReview(new NextRequest(`${origin}/api/admin/moderation/reviews/review-1`), context)).status).toBe(200);
    const claimRequest = new NextRequest(`${origin}/api/admin/moderation/reviews/review-1/claim`, { method: "POST", headers: { origin } });
    expect((await claimReview(claimRequest, context)).status).toBe(200);
    expect(mocks.claim).toHaveBeenCalledWith(mocks.session, "review-1");
  });

  it("requires scoped step-up for dismiss/removal decisions", async () => {
    const request = new NextRequest(`${origin}/api/admin/moderation/reviews/review-1`, {
      method: "PATCH", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ decision: "REMOVE", reason: "Independent review confirmed a policy violation." }),
    });
    expect((await decideReview(request, context)).status).toBe(200);
    expect(mocks.elevation).toHaveBeenCalledWith(request, "MODERATION_WRITE");
    expect(mocks.decide).toHaveBeenCalledWith(expect.objectContaining({ userId: "moderator-1" }), "review-1", {
      decision: "REMOVE", reason: "Independent review confirmed a policy violation.",
    });
  });

  it.each([undefined, "https://untrusted.example"])("rejects claim/decision with origin %s before service access", async (requestOrigin) => {
    const headers = new Headers({ "content-type": "application/json" });
    if (requestOrigin) headers.set("origin", requestOrigin);
    const claim = new NextRequest(`${origin}/api/admin/moderation/reviews/review-1/claim`, { method: "POST", headers });
    const claimResponse = await claimReview(claim, context);
    expect(claimResponse.status).toBe(400);
    expect(await claimResponse.json()).toMatchObject({ error: { code: "BAD_REQUEST", message: "Request origin is invalid" } });
    expect(mocks.claim).not.toHaveBeenCalled();

    const decide = new NextRequest(`${origin}/api/admin/moderation/reviews/review-1`, {
      method: "PATCH", headers,
      body: JSON.stringify({ decision: "DISMISS", reason: "No policy violation was found during review." }),
    });
    const decisionResponse = await decideReview(decide, context);
    expect(decisionResponse.status).toBe(400);
    expect(await decisionResponse.json()).toMatchObject({ error: { code: "BAD_REQUEST", message: "Request origin is invalid" } });
    expect(mocks.elevation).not.toHaveBeenCalled();
    expect(mocks.decide).not.toHaveBeenCalled();
  });
});
