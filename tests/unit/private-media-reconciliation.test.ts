const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  messageFindMany: vi.fn(),
  messageCount: vi.fn(),
  executeRaw: vi.fn(),
  read: vi.fn(),
  providerFor: vi.fn(),
  replace: vi.fn(),
  replaceMessage: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    profile: { findMany: mocks.findMany, count: mocks.count },
    messageAttachment: { findMany: mocks.messageFindMany, count: mocks.messageCount },
    $executeRaw: mocks.executeRaw,
  },
}));
vi.mock("@/server/providers/storage", () => ({ getStorageProvider: mocks.providerFor }));
vi.mock("@/server/services/private-media-service", () => ({
  replaceAvatar: mocks.replace,
  replaceLegacyMessageAttachment: mocks.replaceMessage,
}));

import {
  parsePrivateMediaReconciliationArguments,
  runPrivateMediaReconciliation,
} from "@/server/services/private-media-reconciliation";

const candidate = {
  userId: "user-1",
  avatarUrl: "/api/uploads/user-1/legacy.png",
  avatarStorageObjectId: "legacy-object-1",
  avatarStorageObject: {
    id: "legacy-object-1",
    provider: "local",
    objectKey: "user-1/legacy.png",
    status: "ATTACHED",
    sanitizerVersion: null,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([candidate]);
  mocks.count.mockResolvedValue(2);
  mocks.messageFindMany.mockResolvedValue([]);
  mocks.messageCount.mockResolvedValue(0);
  mocks.executeRaw.mockResolvedValue(1);
  mocks.providerFor.mockReturnValue({ name: "local", read: mocks.read });
  mocks.read.mockResolvedValue({ data: new Uint8Array([1, 2, 3]), contentType: "image/png" });
  mocks.replace.mockResolvedValue({ id: "sanitized-object-1" });
});

describe("private media reconciliation command", () => {
  it("is dry-run by default and requires an exact confirmation token for writes", () => {
    expect(parsePrivateMediaReconciliationArguments([])).toEqual({ apply: false, limit: 100 });
    expect(parsePrivateMediaReconciliationArguments(["--limit=25"])).toEqual({ apply: false, limit: 25 });
    expect(() => parsePrivateMediaReconciliationArguments(["--apply"])).toThrow(/confirm=RECONCILE_SANITIZED_MEDIA/);
    expect(() => parsePrivateMediaReconciliationArguments(["--confirm=RECONCILE_SANITIZED_MEDIA"])).toThrow(/Usage:/);
    expect(parsePrivateMediaReconciliationArguments(["--apply", "--confirm=RECONCILE_SANITIZED_MEDIA", "--limit=10"]))
      .toEqual({ apply: true, limit: 10 });
  });

  it("reports internal legacy candidates and unmanaged URLs without reading or writing bytes in dry-run mode", async () => {
    const result = await runPrivateMediaReconciliation({ apply: false, limit: 10 });

    expect(result).toEqual({
      mode: "dry-run",
      candidates: 1,
      avatarCandidates: 1,
      messageCandidates: 0,
      reconciled: 0,
      failed: 0,
      unmanagedAvatarCount: 2,
      unmanagedAttachmentCount: 0,
      continuationRequired: false,
      admissionMarkerUpdated: false,
      errors: {},
    });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("reads only the inventoried object and uses compare-and-swap avatar replacement", async () => {
    const result = await runPrivateMediaReconciliation({ apply: true, limit: 10 });

    expect(mocks.providerFor).toHaveBeenCalledWith("local");
    expect(mocks.read).toHaveBeenCalledWith("user-1/legacy.png");
    expect(mocks.replace).toHaveBeenCalledWith(
      "user-1",
      { data: new Uint8Array([1, 2, 3]), mimeType: "image/png" },
      expect.objectContaining({ name: "local" }),
      { expectedPreviousObjectId: "legacy-object-1" },
    );
    expect(result).toMatchObject({ mode: "apply", candidates: 1, reconciled: 1, failed: 0, errors: {} });
    expect(JSON.stringify(result)).not.toContain("legacy.png");
  });

  it("reconciles a live legacy attachment into a conversation-scoped sanitized object", async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.messageFindMany.mockResolvedValue([{
      id: "attachment-1",
      storageObjectId: "legacy-message-object-1",
      message: { id: "message-1", senderId: "user-1", conversationId: "conversation-1" },
      storageObject: {
        id: "legacy-message-object-1",
        provider: "local",
        objectKey: "user-1/legacy-message.png",
        status: "ATTACHED",
        sanitizerVersion: null,
      },
    }]);
    mocks.replaceMessage.mockResolvedValue({ id: "sanitized-message-object-1" });

    const result = await runPrivateMediaReconciliation({ apply: true, limit: 10 });

    expect(mocks.read).toHaveBeenCalledWith("user-1/legacy-message.png");
    expect(mocks.replaceMessage).toHaveBeenCalledWith(
      {
        attachmentId: "attachment-1",
        expectedStorageObjectId: "legacy-message-object-1",
        messageId: "message-1",
        conversationId: "conversation-1",
        ownerId: "user-1",
        upload: { data: new Uint8Array([1, 2, 3]), mimeType: "image/png" },
      },
      expect.objectContaining({ name: "local" }),
    );
    expect(result).toMatchObject({
      candidates: 1,
      avatarCandidates: 0,
      messageCandidates: 1,
      reconciled: 1,
      failed: 0,
    });
  });

  it("does not fetch arbitrary profile URLs and reports bounded failure codes", async () => {
    mocks.read.mockResolvedValueOnce(null);

    const result = await runPrivateMediaReconciliation({ apply: true, limit: 10 });

    expect(mocks.read).toHaveBeenCalledWith(candidate.avatarStorageObject.objectKey);
    expect(mocks.read).not.toHaveBeenCalledWith(candidate.avatarUrl);
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(result).toMatchObject({ reconciled: 0, failed: 1, errors: { SOURCE_MISSING: 1 } });
  });

  it("records the exact admission marker only after a complete successful apply", async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);

    const result = await runPrivateMediaReconciliation({ apply: true, limit: 10 });

    expect(result.admissionMarkerUpdated).toBe(true);
    expect(mocks.executeRaw).toHaveBeenCalledOnce();
    const query = mocks.executeRaw.mock.calls[0]?.[0] as { strings?: readonly string[] };
    expect(query.strings?.join(" ")).toContain("private-media-reconciliation");
  });

  it("counts every live attachment without private inventory even when legacy metadata is already null", async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
    mocks.messageCount.mockResolvedValue(1);

    const result = await runPrivateMediaReconciliation({ apply: false, limit: 10 });

    expect(result.unmanagedAttachmentCount).toBe(1);
    expect(mocks.messageCount).toHaveBeenCalledWith({
      where: {
        storageObjectId: null,
        message: { deletedAt: null, conversation: { status: "ACTIVE" } },
      },
    });
  });
});
