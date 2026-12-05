import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), viewer: vi.fn(), restrictions: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { opportunity: { findMany: mocks.findMany }, user: { findUnique: mocks.viewer } } }));
vi.mock("@/server/services/moderation-projection-service", () => ({ activeRestrictionSet: mocks.restrictions, assertModeratedSubjectVisible: vi.fn() }));
import { listOpportunities } from "@/server/services/opportunity-service";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.restrictions.mockResolvedValue({ ids: () => new Set(["removed"]) });
  mocks.findMany.mockResolvedValue([]);
  mocks.viewer.mockResolvedValue(null);
});

describe("opportunity browse and applied collections", () => {
  it.each([undefined, "all"] as const)("excludes the viewer's applications before ranking for %s", async (view) => {
    await listOpportunities("viewer", { view, limit: 10, type: "JOB", q: "React", remote: true });
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      applications: { none: { userId: "viewer" } }, status: "OPEN", type: "JOB", remote: true,
      visibility: "PUBLIC", id: { notIn: ["removed"] }, creator: expect.objectContaining({ status: "ACTIVE" }),
    }), take: 200 }));
  });
  it("keeps every application status in Applied, including closed listings", async () => {
    await listOpportunities("viewer", { view: "applied", limit: 10 });
    const where = mocks.findMany.mock.calls[0]![0].where;
    expect(where.applications).toEqual({ some: { userId: "viewer" } });
    expect(where.status).toBeUndefined();
    expect(where.creator).toMatchObject({ status: "ACTIVE", receivedBlocks: { none: { blockerId: "viewer" } } });
  });
  it.each(["saved", "mine"] as const)("does not remove explicit %s records due to application history", async (view) => {
    await listOpportunities("viewer", { view, limit: 10 });
    const where = mocks.findMany.mock.calls[0]![0].where;
    expect(where.applications).toBeUndefined();
    if (view === "saved") expect(where.saves).toEqual({ some: { userId: "viewer" } });
    else expect(where.creatorId).toBe("viewer");
  });
});
