import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEnv } from "@/lib/config/env";
import { ApiError } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({
  elevation: vi.fn(),
  userAction: vi.fn(),
  reportDecision: vi.fn(),
}));

vi.mock("@/server/services/admin-elevation-service", () => ({ requireAdminElevation: mocks.elevation }));
vi.mock("@/server/services/moderation-admin-service", () => ({
  applyUserModerationAction: mocks.userAction,
  applyReportModerationDecision: mocks.reportDecision,
}));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { PATCH as mutateUser } from "@/app/api/admin/users/[id]/route";
import { PATCH as decideReport } from "@/app/api/admin/reports/[id]/route";

const origin = new URL(getEnv().NEXTAUTH_URL).origin;
const credential = {
  tokenHash: "a".repeat(64), sessionId: "session-admin", userId: "admin-1", role: "ADMIN" as const,
  requiredScope: "MODERATION_WRITE" as const,
};

function request(path: string, body: object, includeOrigin = true) {
  return new NextRequest(`${origin}${path}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...(includeOrigin ? { origin } : {}) },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.elevation.mockResolvedValue(credential);
  mocks.userAction.mockResolvedValue({ id: "action-1", type: "SUSPEND" });
  mocks.reportDecision.mockResolvedValue({ id: "report-1", status: "RESOLVED" });
});

describe("step-up protected moderation mutations", () => {
  it("requires MODERATION_WRITE for suspend/ban and exact account restore", async () => {
    const suspendRequest = request("/api/admin/users/user-2", { action: "SUSPEND", reason: "Repeated unsafe behavior" });
    expect((await mutateUser(suspendRequest, { params: Promise.resolve({ id: "user-2" }) })).status).toBe(200);
    expect(mocks.elevation).toHaveBeenCalledWith(suspendRequest, "MODERATION_WRITE");
    expect(mocks.userAction).toHaveBeenCalledWith(credential, "user-2", { action: "SUSPEND", reason: "Repeated unsafe behavior" });

    const restoreRequest = request("/api/admin/users/user-2", { action: "RESTORE", reason: "Independent review complete", reversesActionId: "action-1" });
    expect((await mutateUser(restoreRequest, { params: Promise.resolve({ id: "user-2" }) })).status).toBe(200);
    expect(mocks.userAction).toHaveBeenLastCalledWith(credential, "user-2", {
      action: "RESTORE", reason: "Independent review complete", reversesActionId: "action-1",
    });
  });

  it("requires the same scoped elevation for exact content removal/restoration decisions", async () => {
    const removeRequest = request("/api/admin/reports/report-1", { status: "RESOLVED", action: "REMOVE_CONTENT", reason: "Confirmed policy violation" });
    expect((await decideReport(removeRequest, { params: Promise.resolve({ id: "report-1" }) })).status).toBe(200);
    expect(mocks.elevation).toHaveBeenCalledWith(removeRequest, "MODERATION_WRITE");
    expect(mocks.reportDecision).toHaveBeenCalledWith(credential, "report-1", {
      status: "RESOLVED", action: "REMOVE_CONTENT", reason: "Confirmed policy violation",
    });

    const restoreRequest = request("/api/admin/reports/report-1", { status: "RESOLVED", action: "RESTORE", reason: "Removal overturned on review", reversesActionId: "remove-1" });
    expect((await decideReport(restoreRequest, { params: Promise.resolve({ id: "report-1" }) })).status).toBe(200);
    expect(mocks.reportDecision).toHaveBeenLastCalledWith(credential, "report-1", {
      status: "RESOLVED", action: "RESTORE", reason: "Removal overturned on review", reversesActionId: "remove-1",
    });
  });

  it("rejects cross-origin and stale-elevation requests before mutations", async () => {
    const crossOrigin = await mutateUser(
      request("/api/admin/users/user-2", { action: "BAN", reason: "Confirmed severe abuse" }, false),
      { params: Promise.resolve({ id: "user-2" }) },
    );
    expect(crossOrigin.status).toBe(400);
    expect(await crossOrigin.json()).toMatchObject({ error: { code: "BAD_REQUEST" } });
    expect(mocks.elevation).not.toHaveBeenCalled();
    expect(mocks.userAction).not.toHaveBeenCalled();

    mocks.elevation.mockRejectedValueOnce(new ApiError(401, "ADMIN_REAUTHENTICATION_REQUIRED", "Administrator reauthentication is required"));
    const stale = await decideReport(
      request("/api/admin/reports/report-1", { status: "DISMISSED", reason: "No policy violation found" }),
      { params: Promise.resolve({ id: "report-1" }) },
    );
    expect(stale.status).toBe(401);
    expect(mocks.reportDecision).not.toHaveBeenCalled();
  });
});
