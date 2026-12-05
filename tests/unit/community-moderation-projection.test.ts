import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn(), comments: vi.fn(), restriction: vi.fn(), restrictions: vi.fn(), circle: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  circlePost: { findFirst: mocks.post }, circleComment: { findMany: mocks.comments },
  contentRestriction: { findFirst: mocks.restriction, findMany: mocks.restrictions },
  circle: { findFirst: mocks.circle }, user: { findFirst: mocks.user },
} }));

import { listCircleComments } from "@/server/services/community-service";

describe("Circle child content moderation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.post.mockResolvedValue({ id: "post", circleId: "circle", authorId: "author", isLocked: false });
    mocks.circle.mockResolvedValue({ id: "circle", creatorId: "owner", visibility: "PUBLIC", members: [] });
    mocks.user.mockResolvedValue({ id: "viewer" });
    mocks.comments.mockResolvedValue([]);
    mocks.restrictions.mockResolvedValue([]);
    mocks.restriction.mockResolvedValue(null);
  });

  it("does not expose comments through a direct post URL after the Circle is removed", async () => {
    mocks.restriction.mockImplementation(async ({ where }: { where: { subjectType: string; subjectId: string } }) =>
      where.subjectType === "CIRCLE" && where.subjectId === "circle" ? { id: "restriction" } : null);
    await expect(listCircleComments("viewer", "post", 20)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.comments).not.toHaveBeenCalled();
  });

  it("returns the authorized discussion when neither the post nor Circle is removed", async () => {
    await expect(listCircleComments("viewer", "post", 20)).resolves.toEqual([]);
    expect(mocks.comments).toHaveBeenCalledOnce();
  });
});
