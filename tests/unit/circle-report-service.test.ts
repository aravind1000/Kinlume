import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => {
  const tx = { contentRestriction: { findMany: vi.fn() }, circlePost: { findFirst: vi.fn() }, circleComment: { findFirst: vi.fn() }, report: { create: vi.fn() }, auditLog: { create: vi.fn() } };
  return { tx, post: { findUnique: vi.fn() }, signalReportTarget: vi.fn(), transaction: vi.fn(async (callback: (db: typeof tx) => unknown) => callback(tx)) };
});
vi.mock("@/lib/db/prisma", () => ({ prisma: { $transaction: mocks.transaction, post: mocks.post } }));
vi.mock("@/server/services/feed-service", () => ({ signalReportTarget: mocks.signalReportTarget }));
import { createReport } from "@/server/services/moderation-service";
import { reportSchema } from "@/lib/validation/moderation";
import { notFound } from "@/lib/http/errors";

describe("typed Circle content reports", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tx.contentRestriction.findMany.mockResolvedValue([]);
    mocks.tx.circlePost.findFirst.mockResolvedValue({ authorId: "author" });
    mocks.tx.circleComment.findFirst.mockResolvedValue({ authorId: "author" });
    mocks.tx.report.create.mockResolvedValue({ id: "report", status: "OPEN", createdAt: new Date("2026-09-30T00:00:00Z") });
    mocks.post.findUnique.mockResolvedValue(null);
  });
  it.each(["CIRCLE_POST", "CIRCLE_COMMENT"] as const)("persists %s with the correct restriction subject and no content snapshot", async (targetType) => {
    const input = { targetType, targetId: "content", reason: "SPAM" as const, details: "Unwanted promotion" };
    expect(reportSchema.safeParse(input).success).toBe(true);
    const result = await createReport("viewer", input);
    expect(result.id).toBe("report");
    expect(mocks.tx.report.create).toHaveBeenCalledWith({ data: { ...input, reporterId: "viewer", reportedUserId: "author" } });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "REPORT_CREATED", metadata: { targetType, reason: "SPAM" } }) }));
  });
  it.each(["CIRCLE_POST", "CIRCLE_COMMENT"] as const)("does not accept an inaccessible %s ID", async (targetType) => {
    mocks.tx.circlePost.findFirst.mockResolvedValue(null);
    mocks.tx.circleComment.findFirst.mockResolvedValue(null);
    await expect(createReport("viewer", { targetType, targetId: "secret", reason: "SPAM" })).rejects.toMatchObject({ status: 404 });
    expect(mocks.tx.report.create).not.toHaveBeenCalled();
  });
  it.each(["CIRCLE_POST", "CIRCLE_COMMENT"] as const)("prevents reporting own %s", async (targetType) => {
    mocks.tx.circlePost.findFirst.mockResolvedValue({ authorId: "viewer" });
    mocks.tx.circleComment.findFirst.mockResolvedValue({ authorId: "viewer" });
    await expect(createReport("viewer", { targetType, targetId: "own", reason: "SPAM" })).rejects.toMatchObject({ status: 400 });
    expect(mocks.tx.report.create).not.toHaveBeenCalled();
  });
  it("filters removed subjects and private membership within the report transaction", async () => {
    mocks.tx.contentRestriction.findMany.mockResolvedValue([{ subjectType: "CIRCLE", subjectId: "hidden-circle" }, { subjectType: "CIRCLE_COMMENT", subjectId: "hidden-comment" }]);
    await createReport("viewer", { targetType: "CIRCLE_COMMENT", targetId: "comment", reason: "SPAM" });
    const where = mocks.tx.circleComment.findFirst.mock.calls[0]![0].where;
    expect(where.AND.id.notIn).toEqual(["hidden-comment"]);
    expect(where.post.circle.id.notIn).toEqual(["hidden-circle"]);
    expect(where.post.circle.OR).toEqual([{ visibility: "PUBLIC" }, { members: { some: { userId: "viewer", status: "ACTIVE" } } }]);
    expect(where.author.initiatedBlocks).toEqual({ none: { blockedId: "viewer" } });
  });
  it("normalizes legacy POST Circle reports through the same protected lookup", async () => {
    await createReport("viewer", { targetType: "POST", targetId: "circle-post", reason: "SPAM" });
    expect(mocks.tx.circlePost.findFirst).toHaveBeenCalled();
    expect(mocks.tx.report.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ targetType: "CIRCLE_POST" }) }));
    mocks.tx.circlePost.findFirst.mockResolvedValue(null);
    await expect(createReport("viewer", { targetType: "POST", targetId: "hidden", reason: "SPAM" })).rejects.toMatchObject({ status: 404 });
  });
  it("never falls back to Circle content when access to an existing Signal is denied", async () => {
    mocks.post.findUnique.mockResolvedValue({ id: "private-signal" });
    mocks.signalReportTarget.mockRejectedValue(notFound("Signal"));
    await expect(createReport("viewer", { targetType: "POST", targetId: "private-signal", reason: "SPAM" })).rejects.toMatchObject({ status: 404 });
    expect(mocks.post.findUnique).toHaveBeenCalledWith({ where: { id: "private-signal" }, select: { id: true } });
    expect(mocks.signalReportTarget).toHaveBeenCalledWith(mocks.tx, "viewer", "POST", "private-signal");
    expect(mocks.tx.circlePost.findFirst).not.toHaveBeenCalled();
    expect(mocks.tx.report.create).not.toHaveBeenCalled();
    expect(mocks.tx.auditLog.create).not.toHaveBeenCalled();
  });
});
