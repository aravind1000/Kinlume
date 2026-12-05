import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { anonymousIntroductionSchema, reactionSchema } from "@/lib/validation/messaging";
import { reportSchema } from "@/lib/validation/moderation";
import {
  containsPreRevealContactInfo,
  isAnonymousIntroductionUniquenessConflict,
  projectAnonymousMessage,
  projectAnonymousNotification,
  projectAnonymousParticipant,
  projectRevealedAnonymousIdentity,
} from "@/server/services/anonymous-introduction-policy";
import { isRetryablePairTransactionError } from "@/server/services/pair-lifecycle";

describe("anonymous introduction policy", () => {
  it("accepts only the server-owned reaction set and rejects contact-shaped reaction payloads", () => {
    for (const emoji of ["👍", "❤️", "😂", "🎉", "👀", "🙏"]) {
      expect(reactionSchema.parse({ emoji })).toEqual({ emoji });
    }
    for (const emoji of ["9876543210", "a@b.co", "@hidden_name", "call me", "🙂🙂"]) {
      expect(reactionSchema.safeParse({ emoji }).success).toBe(false);
    }
  });

  it.each([
    "Email me at member@example.com",
    "Call +91 98765 43210",
    "Open https://example.com/profile",
    "Find the details at example.com/profile",
    "Find the details at builder.xyz/profile",
    "Review my portfolio at studio.tech",
    "The brief is on prototype.site/alpha",
    "Find me @private_handle",
    "find me:@private_handle",
    "reach me (@private_handle)",
    "my handle:@private_handle",
    "contact me:@private_handle",
    "my username is hidden_name",
    "my handle is hidden_name",
    "our account: studio_name",
    "find me on instagram hidden_name",
    "reach me at LinkedIn hidden-name",
    "contact me on Discord hidden.name",
    "message me on Telegram hidden_name",
    "follow me on X hidden_name",
    "My LinkedIn is private-builder",
    "Your Instagram: hidden_name",
    "our Instagram: studio_name",
    "what is your Instagram",
    "share your LinkedIn",
    "send your LinkedIn",
    "share your phone number",
  ])("rejects pre-reveal contact disclosure: %s", (text) => {
    expect(containsPreRevealContactInfo(text, ["Aravind", "aravind@nexion.test"])).toBe(true);
  });

  it.each([
    "My Instagram growth strategy needs work.",
    "Your LinkedIn mentoring plan is useful.",
    "My Discord community moderation plan needs work.",
    "Your Telegram product analysis is useful.",
    "Our Instagram creator research is progressing.",
    "Share your LinkedIn mentoring plan with the group.",
    "What is your Instagram growth strategy?",
  ])("allows ordinary possessive platform discussion: %s", (text) => {
    expect(containsPreRevealContactInfo(text, ["aravind@nexion.test", "sarah@nexion.test"])).toBe(false);
  });

  it("recognizes retryable pair transaction errors without relying on runtime instanceof identity", () => {
    expect(isRetryablePairTransactionError({ code: "P2034" })).toBe(true);
    expect(isRetryablePairTransactionError({ code: "P2010", meta: { code: "40001" } })).toBe(true);
    expect(isRetryablePairTransactionError({ code: "P2010", meta: { code: "40P01" } })).toBe(true);
    expect(isRetryablePairTransactionError(new Prisma.PrismaClientKnownRequestError("write conflict", { code: "P2034", clientVersion: "test" }))).toBe(true);
    expect(isRetryablePairTransactionError({ code: "P2010", meta: { code: "42601" } })).toBe(false);
    expect(isRetryablePairTransactionError(new Error("Transaction failed due to a write conflict"))).toBe(false);
  });

  it("uses bounded participant tokens while ignoring unsafe short/common values", () => {
    expect(containsPreRevealContactInfo("I am Aravind and build reliable systems.", ["Aravind", "aravind@nexion.test"])).toBe(true);
    expect(containsPreRevealContactInfo("We can explore AI and product design.", ["AI", "a@nexion.test", "the"])).toBe(false);
  });

  it("accepts useful context without direct-contact information", () => {
    for (const text of [
      "We both want to validate an education product with teachers.",
      "Let's test the prototype with five teachers.",
      "Compare React 19.2 and Node 24.1 behavior.",
      "We can discuss Instagram growth.",
      "Compare social identity UX.",
      "The product needs a username field.",
      "Let's compare handle validation patterns.",
      "Find mentors on LinkedIn for market research.",
    ]) {
      expect(containsPreRevealContactInfo(text, ["aravind@nexion.test", "sarah@nexion.test"])).toBe(false);
    }
  });

  it.each([
    { target: ["matchId"] },
    { target: ["pairKey"] },
    { target: "AnonymousIntroduction_matchId_key" },
    { target: "AnonymousIntroduction_pairKey_key" },
  ])("recognizes only the anonymous lifecycle uniqueness targets: %j", (meta) => {
    const error = new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test", meta });
    expect(isAnonymousIntroductionUniquenessConflict(error)).toBe(true);
  });

  it.each([
    { code: "P2002", meta: { target: ["conversationId"] } },
    { code: "P2002", meta: { target: "Notification_pkey" } },
    { code: "P2034", meta: undefined },
  ])("does not swallow unrelated database errors: %j", ({ code, meta }) => {
    const error = new Prisma.PrismaClientKnownRequestError("database error", { code, clientVersion: "test", meta });
    expect(isAnonymousIntroductionUniquenessConflict(error)).toBe(false);
  });

  it("validates the match-owned request payload and exact duration bounds", () => {
    expect(anonymousIntroductionSchema.parse({ matchId: "match", relationshipType: "COLLABORATION", sharedContext: "Explore one useful project together.", durationMinutes: 5 })).toEqual({
      matchId: "match",
      relationshipType: "COLLABORATION",
      sharedContext: "Explore one useful project together.",
      durationMinutes: 5,
    });
    expect(() => anonymousIntroductionSchema.parse({ matchId: "match", relationshipType: "COLLABORATION", sharedContext: "Explore one useful project together.", durationMinutes: 4 })).toThrow();
    expect(() => anonymousIntroductionSchema.parse({ matchId: "match", relationshipType: "COLLABORATION", sharedContext: "Explore one useful project together.", durationMinutes: 31 })).toThrow();
    expect(() => anonymousIntroductionSchema.parse({ matchId: "match", userId: "client-selected-peer", relationshipType: "COLLABORATION", sharedContext: "Explore one useful project together.", durationMinutes: 5 })).toThrow();
  });

  it("projects pre-reveal participants with no database or peer identifiers", () => {
    expect(projectAnonymousParticipant({ id: "participant", userId: "viewer", status: "ACTIVE", anonymousLabel: "Aurora", revealConsentAt: new Date(), joinedAt: new Date() }, "viewer", false, null)).toEqual({ isViewer: true, anonymousLabel: "Aurora", revealConsented: true });
    expect(projectAnonymousParticipant({ id: "peer-participant", userId: "peer", status: "ACTIVE", anonymousLabel: "Comet", revealConsentAt: new Date(), joinedAt: new Date() }, "viewer", false, null)).toEqual({ isViewer: false, anonymousLabel: "Comet" });
  });

  it("limits the post-reveal identity grant and anonymous notifications to explicit allowlists", () => {
    const participant = projectAnonymousParticipant({ id: "participant", userId: "peer", status: "ACTIVE", anonymousLabel: "Comet", revealConsentAt: new Date(), joinedAt: new Date() }, "viewer", true, { id: "peer", name: "Peer Name", avatarUrl: null, headline: "Builder" });
    expect(participant && "user" in participant ? Object.keys(participant.user ?? {}).sort() : []).toEqual(["avatarUrl", "headline", "id", "name"].sort());
    const notification = projectAnonymousNotification({ id: "notification", type: "MESSAGE", title: "New anonymous message", body: "Safe preview", actionUrl: "/messages?conversation=conversation", readAt: null, createdAt: new Date() });
    expect(Object.keys(notification).sort()).toEqual(["actionUrl", "body", "createdAt", "id", "readAt", "title", "type"].sort());
  });

  it("keeps private identity fields hidden after mutual reveal", () => {
    const hidden = projectRevealedAnonymousIdentity({
      id: "peer",
      profile: { firstName: "Private", lastName: "Person", avatarUrl: "https://example.test/private.png", headline: "Quietly exploring" },
      preference: { defaultProfileVisibility: "PUBLIC" },
      profilePrivacy: [
        { field: "name", visibility: "PRIVATE" },
        { field: "avatarUrl", visibility: "PRIVATE" },
        { field: "headline", visibility: "MATCHING_ONLY" },
      ],
    }, true);
    expect(hidden).toEqual({ id: "peer", name: "Kinlume member", avatarUrl: null, headline: null });

    const defaultPrivate = projectRevealedAnonymousIdentity({
      id: "peer-default",
      profile: { firstName: "Default", lastName: "Private", avatarUrl: "https://example.test/default.png", headline: "Hidden by default" },
      preference: { defaultProfileVisibility: "PRIVATE" },
      profilePrivacy: [],
    }, true);
    expect(defaultPrivate).toEqual({ id: "peer-default", name: "Kinlume member", avatarUrl: null, headline: null });
  });

  it("accepts anonymous report targets but rejects client-selected peer fields", () => {
    expect(reportSchema.parse({ targetType: "ANONYMOUS_INTRODUCTION", targetId: "intro", reason: "OTHER" })).toMatchObject({ targetType: "ANONYMOUS_INTRODUCTION" });
    expect(reportSchema.parse({ targetType: "CONVERSATION", targetId: "conversation", reason: "UNSAFE_BEHAVIOR" })).toMatchObject({ targetType: "CONVERSATION" });
    expect(reportSchema.safeParse({ targetType: "CONVERSATION", targetId: "conversation", reason: "OTHER", reportedUserId: "client-selected-peer" }).success).toBe(false);
  });

  it("projects pre-reveal messages and reactions with the exact public key allowlist", () => {
    const projected = projectAnonymousMessage({
      id: "message", conversationId: "conversation", senderId: "peer", type: "TEXT", body: "Safe context", sanitizedBody: "Safe context",
      createdAt: new Date("2026-09-29T00:00:00.000Z"), editedAt: null, deletedAt: null, replyToId: null,
      reactions: [
        { id: "reaction", messageId: "message", userId: "peer", emoji: "👍", createdAt: new Date("2026-09-29T00:00:01.000Z") },
        { id: "unsafe-reaction", messageId: "message", userId: "peer", emoji: "a@b.co", createdAt: new Date("2026-09-29T00:00:02.000Z") },
      ],
      attachments: [{ id: "attachment", messageId: "message", objectKey: "secret", fileName: "name.pdf", mimeType: "application/pdf", sizeBytes: 10, createdAt: new Date() }],
    }, "viewer", false);
    expect(Object.keys(projected).sort()).toEqual(["attachments", "body", "conversationId", "createdAt", "editedAt", "id", "mine", "reactions", "replyToId", "type"].sort());
    expect(projected.attachments).toEqual([]);
    expect(projected.reactions).toEqual([{ emoji: "👍", mine: false, createdAt: new Date("2026-09-29T00:00:01.000Z") }]);
  });
});
