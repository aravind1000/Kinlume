import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findObject: vi.fn(),
  readObject: vi.fn(),
  getStorageProvider: vi.fn(),
  connectionCount: vi.fn(),
  blockCount: vi.fn(),
  reportCount: vi.fn(),
  restriction: vi.fn(),
  findConversation: vi.fn(),
  findMember: vi.fn(),
  databaseClock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  storageObject: { findUnique: mocks.findObject },
  connection: { count: mocks.connectionCount },
  block: { count: mocks.blockCount },
  report: { count: mocks.reportCount },
  contentRestriction: { findFirst: mocks.restriction },
  $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
    user: { findFirst: mocks.findMember },
    conversation: { findFirst: mocks.findConversation },
    contentRestriction: { findFirst: mocks.restriction },
    $queryRaw: mocks.databaseClock,
  }),
} }));
vi.mock("@/server/providers/storage", () => ({ getStorageProvider: mocks.getStorageProvider }));

import { readPrivateMedia } from "@/server/services/private-media-service";

function avatar(visibility: "PUBLIC" | "PRIVATE") {
  return {
    id: "opaque-id",
    ownerId: "owner-id",
    conversationId: null,
    purpose: "PROFILE_AVATAR",
    status: "ATTACHED",
    provider: "s3",
    objectKey: "private/11111111-1111-4111-8111-111111111111.webp",
    mimeType: "image/webp",
    sanitizerVersion: "v1",
    width: 1,
    height: 1,
    sizeBytes: 3,
    checksum: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
    expiresAt: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    attachment: null,
    owner: {
      id: "owner-id",
      status: "ACTIVE",
      emailVerifiedAt: new Date(),
      onboardingCompleted: true,
      preference: { defaultProfileVisibility: "PUBLIC" },
      profilePrivacy: [{ field: "avatarUrl", visibility }],
      profile: { id: "profile-id", avatarStorageObjectId: "opaque-id" },
    },
  };
}

describe("private media two-phase authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connectionCount.mockResolvedValue(0);
    mocks.blockCount.mockResolvedValue(0);
    mocks.reportCount.mockResolvedValue(0);
    mocks.restriction.mockResolvedValue(null);
    mocks.getStorageProvider.mockReturnValue({ read: mocks.readObject });
    mocks.readObject.mockResolvedValue({ data: new Uint8Array([1, 2, 3]), contentType: "image/webp" });
    mocks.findMember.mockResolvedValue({ id: "viewer" });
    mocks.databaseClock.mockResolvedValue([{ now: new Date("2026-09-30T12:00:00Z") }]);
  });

  it("reads only after initial authorization and denies when privacy is revoked before response", async () => {
    mocks.findObject.mockResolvedValueOnce(avatar("PUBLIC")).mockResolvedValueOnce(avatar("PRIVATE"));
    await expect(readPrivateMedia(undefined, "opaque-id")).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(mocks.readObject).toHaveBeenCalledTimes(1);
  });

  it("returns verified bytes when both authorization checks see the same public object", async () => {
    mocks.findObject.mockResolvedValue(avatar("PUBLIC"));
    const result = await readPrivateMedia(undefined, "opaque-id");
    expect(result.bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(mocks.readObject).toHaveBeenCalledTimes(1);
    expect(mocks.findObject).toHaveBeenCalledTimes(2);
  });

  it.each([["USER", "owner-id"], ["PROFILE", "profile-id"]])("rejects an avatar when its %s is removed", async (subjectType, subjectId) => {
    mocks.findObject.mockResolvedValue(avatar("PUBLIC"));
    mocks.restriction.mockImplementation(async ({ where }: { where: { subjectType: string; subjectId: string } }) =>
      where.subjectType === subjectType && where.subjectId === subjectId ? { id: "restriction" } : null);
    await expect(readPrivateMedia(undefined, "opaque-id")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.readObject).not.toHaveBeenCalled();
  });

  it("denies an attachment when its source message is removed before reading bytes", async () => {
    mocks.findObject.mockResolvedValue({ ...avatar("PUBLIC"), purpose: "MESSAGE_IMAGE", conversationId: "chat", attachment: { message: { id: "message", conversationId: "chat", deletedAt: null } } });
    mocks.restriction.mockImplementation(async ({ where }: { where: { subjectType: string; subjectId: string } }) =>
      where.subjectType === "MESSAGE" && where.subjectId === "message" ? { id: "restriction" } : null);
    await expect(readPrivateMedia("viewer", "opaque-id")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.readObject).not.toHaveBeenCalled();
  });

  const cutoff = new Date("2026-09-30T10:00:00Z");
  function attachedImage(createdAt: Date) {
    return { ...avatar("PUBLIC"), purpose: "MESSAGE_IMAGE", conversationId: "chat", attachment: { message: { id: "message", conversationId: "chat", deletedAt: null, createdAt } } };
  }
  function groupConversation(historyClearedAt: Date | null) {
    return { id: "chat", kind: "GROUP", status: "ACTIVE", identityRevealedAt: null, anonymousExpiresAt: null, connectionId: null, circleId: null, eventId: null, constellationId: null, participants: [{ userId: "viewer", historyClearedAt }] };
  }

  it.each([new Date("2026-09-30T09:59:59Z"), cutoff])("rejects images at or before the viewer's history cutoff (%s)", async (createdAt) => {
    mocks.findObject.mockResolvedValue(attachedImage(createdAt));
    mocks.findConversation.mockResolvedValue(groupConversation(cutoff));
    await expect(readPrivateMedia("viewer", "opaque-id")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.readObject).not.toHaveBeenCalled();
  });

  it("still serves the peer's retained copy and images sent after the viewer's cutoff", async () => {
    mocks.findObject.mockResolvedValue(attachedImage(new Date("2026-09-30T10:00:01Z")));
    mocks.findConversation.mockResolvedValue(groupConversation(cutoff));
    expect((await readPrivateMedia("viewer", "opaque-id")).bytes).toEqual(new Uint8Array([1, 2, 3]));
    mocks.findObject.mockResolvedValue(attachedImage(new Date("2026-09-30T09:59:59Z")));
    mocks.findConversation.mockResolvedValue(groupConversation(null));
    expect((await readPrivateMedia("viewer", "opaque-id")).bytes).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("revokes an image when the viewer deletes history while bytes are being fetched", async () => {
    mocks.findObject.mockResolvedValue(attachedImage(new Date("2026-09-30T09:59:59Z")));
    mocks.findConversation.mockResolvedValueOnce(groupConversation(null)).mockResolvedValueOnce(groupConversation(cutoff));
    await expect(readPrivateMedia("viewer", "opaque-id")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.readObject).toHaveBeenCalledTimes(1);
  });
});
