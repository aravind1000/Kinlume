import { beforeEach, describe, expect, it, vi } from "vitest";

const database = vi.hoisted(() => ({ findUser: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({
  prisma: { user: { findUnique: database.findUser } },
}));
vi.mock("@/lib/auth/password", () => ({
  hashPassword: vi.fn(),
  verifyPassword: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/server/providers/storage", () => ({ getStorageProvider: vi.fn() }));
vi.mock("@/server/providers/payment", () => ({ getPaymentProvider: vi.fn() }));

import { exportAccount } from "@/server/services/account-service";

describe("account legal evidence export", () => {
  beforeEach(() => vi.clearAllMocks());

  it("exports adult confirmation and accepted document versions without private evidence hashes", async () => {
    const acceptedAt = new Date("2026-09-29T09:00:00.000Z");
    database.findUser
      .mockResolvedValueOnce({ id: "member-1", passwordHash: "hash", status: "ACTIVE" })
      .mockResolvedValueOnce({
        id: "member-1",
        email: "member@example.com",
        adultEligibilityConfirmedAt: acceptedAt,
        referrals: [{ id: "referral-1", status: "INVITED", createdAt: acceptedAt }],
        legalAcceptances: [{
          acceptedAt,
          documentVersion: {
            kind: "TERMS",
            version: "2026-09-29",
            effectiveAt: acceptedAt,
          },
        }],
      });

    const exported = await exportAccount("member-1", "ExamplePassword123!");

    expect(database.findUser).toHaveBeenNthCalledWith(2, expect.objectContaining({
      select: expect.objectContaining({
        adultEligibilityConfirmedAt: true,
        legalAcceptances: {
          select: {
            acceptedAt: true,
            documentVersion: { select: { kind: true, version: true, effectiveAt: true } },
          },
          orderBy: [{ acceptedAt: "asc" }, { id: "asc" }],
        },
        referrals: {
          select: {
            id: true,
            code: true,
            status: true,
            rewardType: true,
            registeredAt: true,
            onboardedAt: true,
            activatedAt: true,
            rewardedAt: true,
            createdAt: true,
            updatedAt: true,
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      }),
    }));

    expect(exported.account).toMatchObject({
      adultEligibilityConfirmedAt: acceptedAt,
      legalAcceptances: [{
        acceptedAt,
        documentVersion: { kind: "TERMS", version: "2026-09-29", effectiveAt: acceptedAt },
      }],
    });
    expect(JSON.stringify(exported)).not.toMatch(/invitedEmailHash|ipHash|userAgentHash|evidenceFormatVersion|evidenceKeyVersion|contentHash/);
  });

  it("uses the private-media attachment projector and never exports storage internals", async () => {
    database.findUser
      .mockResolvedValueOnce({ id: "member-1", passwordHash: "hash", status: "ACTIVE" })
      .mockResolvedValueOnce({
        id: "member-1",
        sentMessages: [{
          id: "message-1",
          body: "Architecture sketch",
          attachments: [{
            id: "attachment-1",
            altText: "A system architecture sketch",
            position: 0,
            objectKey: "must-not-export",
            storageObjectId: "object-1",
            storageObject: {
              id: "object-1",
              status: "ATTACHED",
              sanitizerVersion: "sanitizer-v1",
              sizeBytes: 1_234,
              width: 640,
              height: 480,
              provider: "must-not-export",
              objectKey: "must-not-export",
              checksum: "must-not-export",
            },
          }],
        }],
      });

    const exported = await exportAccount("member-1", "ExamplePassword123!");

    expect(exported.account.sentMessages[0]?.attachments).toEqual([{
      id: "object-1",
      url: "/api/media/object-1",
      mimeType: "image/webp",
      fileName: "shared-image.webp",
      sizeBytes: 1_234,
      width: 640,
      height: 480,
      altText: "A system architecture sketch",
      position: 0,
    }]);
    expect(JSON.stringify(exported.account.sentMessages)).not.toMatch(/objectKey|provider|checksum|sanitizerVersion|storageObjectId|status/);
  });

  it("includes a member's signal interactions without expanding another author's content", async () => {
    const createdAt = new Date("2026-10-03T09:00:00.000Z");
    const interactions = {
      posts: [{ id: "own-signal", authorId: "member-1", body: "My own progress", repostOfId: "source-signal" }],
      postComments: [{ id: "own-comment", postId: "source-signal", authorId: "member-1", body: "My contribution" }],
      postReactions: [{ postId: "source-signal", userId: "member-1", createdAt }],
      postCommentReactions: [{ commentId: "source-comment", userId: "member-1", createdAt }],
      postSaves: [{ postId: "source-signal", userId: "member-1", createdAt }],
    };
    database.findUser
      .mockResolvedValueOnce({ id: "member-1", passwordHash: "hash", status: "ACTIVE" })
      .mockResolvedValueOnce({ id: "member-1", ...interactions });

    const exported = await exportAccount("member-1", "ExamplePassword123!");

    expect(exported.account).toMatchObject(interactions);
    expect(database.findUser).toHaveBeenNthCalledWith(2, expect.objectContaining({
      select: expect.objectContaining({
        posts: { include: { images: { select: {
          position: true, altText: true,
          storageObject: { select: { id: true, purpose: true, status: true, sanitizerVersion: true, mimeType: true, width: true, height: true, sizeBytes: true } },
        } } } },
        postComments: true, postReactions: true,
        postCommentReactions: true, postSaves: true,
      }),
    }));
    // Relations are scalar interaction records; export never follows a repost,
    // saved post, or reaction into content whose visibility may have changed.
    expect(exported.account.postSaves[0]).not.toHaveProperty("post");
    expect(exported.account.posts[0]).not.toHaveProperty("repostOf");
  });

  it("exports only safe authenticated image references for the member's own signals", async () => {
    database.findUser
      .mockResolvedValueOnce({ id: "member-1", passwordHash: "hash", status: "ACTIVE" })
      .mockResolvedValueOnce({ id: "member-1", posts: [{
        id: "signal-1", body: "My architecture sketch", images: [{
          id: "private-attachment-id", storageObjectId: "image-1", position: 0, altText: "A useful diagram",
          storageObject: { id: "image-1", purpose: "POST_IMAGE", status: "ATTACHED", sanitizerVersion: "nexion-sharp-webp-v1",
            mimeType: "image/webp", width: 640, height: 480, sizeBytes: 1_234,
            objectKey: "private-provider-key", provider: "private-provider", checksum: "private-checksum" },
        }],
      }] });

    const exported = await exportAccount("member-1", "ExamplePassword123!");

    expect(exported.account.posts[0]?.images).toEqual([{
      id: "image-1", url: "/api/feed/images/image-1", mimeType: "image/webp",
      width: 640, height: 480, sizeBytes: 1_234, altText: "A useful diagram", position: 0,
    }]);
    expect(JSON.stringify(exported.account.posts)).not.toMatch(/storageObject|objectKey|provider|checksum|sanitizerVersion|private-/);
  });

  it("excludes cleared chat history and reaction references without leaking cutoff metadata", async () => {
    const cutoff = new Date("2026-09-30T10:00:00Z");
    const before = new Date(cutoff.getTime() - 1);
    const after = new Date(cutoff.getTime() + 1);
    const conversation = { participants: [{ historyClearedAt: cutoff }] };
    database.findUser
      .mockResolvedValueOnce({ id: "member-1", passwordHash: "hash", status: "ACTIVE" })
      .mockResolvedValueOnce({
        id: "member-1",
        sentMessages: [
          { id: "old", createdAt: before, body: "cleared message", attachments: [], conversation },
          { id: "boundary", createdAt: cutoff, body: "cleared boundary", attachments: [], conversation },
          { id: "new", createdAt: after, body: "new message", attachments: [], conversation, replyToId: "old", replyTo: { createdAt: before, deletedAt: null } },
          { id: "retained", createdAt: before, body: "another conversation", attachments: [], conversation: { participants: [{ historyClearedAt: null }] } },
        ],
        messageReactions: [
          { id: "old-reaction", messageId: "old", emoji: "👍", message: { createdAt: before, conversation } },
          { id: "new-reaction", messageId: "new", emoji: "👍", message: { createdAt: after, conversation } },
        ],
      });
    const exported = await exportAccount("member-1", "ExamplePassword123!");
    expect(exported.account.sentMessages.map(({ id }) => id)).toEqual(["new", "retained"]);
    expect(exported.account.sentMessages[0]?.replyToId).toBeNull();
    expect(exported.account.messageReactions).toEqual([{ id: "new-reaction", messageId: "new", emoji: "👍" }]);
    expect(JSON.stringify(exported)).not.toMatch(/cleared message|cleared boundary|historyClearedAt|participants/);
    expect(database.findUser.mock.calls[1]?.[0].select.sentMessages.include.conversation.select.participants.where).toEqual({ userId: "member-1" });
  });

  it("serializes paid subscriptions without worker revisions, claims, or private provider identifiers", async () => {
    const now = new Date("2026-09-30T10:00:00.000Z");
    database.findUser
      .mockResolvedValueOnce({ id: "member-1", passwordHash: "hash", status: "ACTIVE" })
      .mockResolvedValueOnce({
        id: "member-1",
        planCode: "PRO",
        subscriptions: [{
          id: "subscription-1",
          planId: "plan-pro",
          billingStatus: "ACTIVE",
          currentPeriodStart: now,
          currentPeriodEnd: now,
          cancelAtPeriodEnd: false,
          createdAt: now,
          updatedAt: now,
          plan: { code: "PRO", name: "Kinlume PRO" },
          reconciliationRevision: 9_007_199_254_740_993n,
          claimFencingToken: 17n,
          claimId: "private-claim",
          claimHolderId: "private-worker",
          provider: "provider-internal",
          providerCustomerId: "private-customer",
          providerSubscriptionId: "private-subscription",
          lastObservedProviderEventId: "private-provider-event",
        }],
        storageObjects: [{ id: "avatar-1", fileName: "profile-image.webp", mimeType: "image/webp", sizeBytes: 123, createdAt: now }],
      });

    const exported = await exportAccount("member-1", "ExamplePassword123!");
    const response = Response.json(exported);
    const payload = await response.json();

    expect(payload.account.subscriptions).toEqual([{
      id: "subscription-1", planId: "plan-pro", billingStatus: "ACTIVE",
      currentPeriodStart: now.toISOString(), currentPeriodEnd: now.toISOString(),
      cancelAtPeriodEnd: false, createdAt: now.toISOString(), updatedAt: now.toISOString(),
      plan: { code: "PRO", name: "Kinlume PRO" },
    }]);
    expect(JSON.stringify(payload)).not.toMatch(/reconciliation|claim|provider|private-/i);
    const query = database.findUser.mock.calls[1]?.[0];
    expect(query.select.subscriptions).toEqual({
      select: {
        id: true, planId: true, billingStatus: true,
        currentPeriodStart: true, currentPeriodEnd: true, cancelAtPeriodEnd: true,
        createdAt: true, updatedAt: true, plan: { select: { code: true, name: true } },
      },
    });
  });
});
