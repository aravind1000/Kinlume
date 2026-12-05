import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  match: { findFirst: mocks.find, updateMany: mocks.update },
  $transaction: mocks.transaction,
} }));

import { setMatchSaved } from "@/server/services/matching-service";

describe("removing saved people", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.find.mockResolvedValue({ status: "SAVED" });
    mocks.update.mockResolvedValue({ count: 1 });
  });

  it("removes only the caller's bookmark without reopening the peer or charging discovery", async () => {
    expect(await setMatchSaved("viewer", "match", false)).toEqual({ matchId: "match", saved: false });
    expect(mocks.find).toHaveBeenCalledWith({ where: { id: "match", userId: "viewer" }, select: { status: true } });
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "match", userId: "viewer", status: "SAVED" }, data: { status: "VIEWED" } });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("is idempotent for already unsaved matches and preserves fresh-card accounting", async () => {
    mocks.find.mockResolvedValue({ status: "GENERATED" });
    mocks.update.mockResolvedValue({ count: 0 });
    await expect(setMatchSaved("viewer", "match", false)).resolves.toMatchObject({ saved: false });
    expect(mocks.update.mock.calls[0]![0].where.status).toBe("SAVED");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects foreign matches and retains terminal match statuses", async () => {
    mocks.find.mockResolvedValue(null);
    await expect(setMatchSaved("viewer", "foreign", false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const status of ["ACCEPTED", "DECLINED", "EXPIRED"]) {
      mocks.find.mockResolvedValue({ status });
      await expect(setMatchSaved("viewer", "match", false)).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
