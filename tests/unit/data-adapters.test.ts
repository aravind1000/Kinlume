import { describe, expect, it } from "vitest";
import {
  adaptAnonymousIntroductions,
  adaptAcceptedConnection,
  adaptCircles,
  adaptConversationMessages,
  adaptConnections,
  adaptConversations,
  adaptEvents,
  adaptMatches,
  adaptOpportunities,
  adaptViewerConnectionFeedback,
} from "@/components/nexus/data-adapters";

describe("product data adapters", () => {
  const person = {
    id: "peer-1",
    profile: {
      firstName: "Sarah",
      lastName: "Chen",
      headline: "Product designer",
      avatarUrl: null,
      city: "Bengaluru",
      country: "India",
    },
  };
  const activeConnection = {
    id: "connection-1",
    relationshipType: "COLLABORATION",
    introduction: "Compare a focused product and engineering goal.",
    connectedAt: "2026-09-29T10:00:00.000Z",
    person,
    conversation: { id: "conversation-1", lastMessageAt: null },
    viewerFeedback: { rating: "USEFUL", reason: "We chose a concrete next step." },
  };

  it("strictly adapts minimized connection, request, and accepted-response DTOs", () => {
    const payload = {
      connections: [{
        ...activeConnection,
        relationship: { positiveFeedback: 99, negativeFeedback: 42 },
        feedback: [{ userId: "peer-1", rating: "BAD_MATCH", reason: "Private peer input" }],
        userAId: "viewer",
        userBId: "peer-1",
      }],
      incoming: [{
        id: "incoming-1",
        relationshipType: "MENTORSHIP",
        reason: "Compare leadership experience.",
        commonGround: null,
        message: "Would you like to talk?",
        createdAt: "2026-09-29T11:00:00.000Z",
        sender: person,
      }],
      outgoing: [{
        id: "outgoing-1",
        relationshipType: "LEARNING",
        reason: "Practice a new skill together.",
        commonGround: "TypeScript",
        message: null,
        createdAt: "2026-09-29T12:00:00.000Z",
        receiver: person,
      }],
    };

    const rows = adaptConnections(payload);
    expect(rows).toHaveLength(3);
    expect(rows?.[0]).toEqual({
      id: "connection-1",
      personId: "peer-1",
      name: "Sarah Chen",
      initials: "SC",
      headline: "Product designer",
      relationshipType: "COLLABORATION",
      location: "Bengaluru, India",
      introduction: "Compare a focused product and engineering goal.",
      connectedAt: "2026-09-29T10:00:00.000Z",
      conversationId: "conversation-1",
      conversationLastMessageAt: null,
      viewerFeedback: { rating: "USEFUL", reason: "We chose a concrete next step." },
      kind: "connected",
    });
    expect(rows?.[1]).toMatchObject({ id: "incoming-1", personId: "peer-1", kind: "incoming", requestId: "incoming-1", reason: "Compare leadership experience." });
    expect(rows?.[2]).toMatchObject({ id: "outgoing-1", personId: "peer-1", kind: "outgoing", requestId: "outgoing-1", commonGround: "TypeScript" });
    expect(JSON.stringify(rows)).not.toMatch(/positiveFeedback|negativeFeedback|Private peer input|userAId|userBId/);

    expect(adaptAcceptedConnection({ connection: activeConnection })).toEqual(rows?.[0]);
    expect(adaptViewerConnectionFeedback({ feedback: { rating: "BAD_MATCH", reason: null } })).toEqual({ rating: "BAD_MATCH", reason: null });
  });

  it.each(["EXTREMELY_USEFUL", "USEFUL", "NEUTRAL", "NOT_USEFUL", "BAD_MATCH"])("accepts the exact feedback rating %s", (rating) => {
    const rows = adaptConnections({ connections: [{ ...activeConnection, viewerFeedback: { rating, reason: null } }], incoming: [], outgoing: [] });
    const connection = rows?.[0];
    expect(connection?.kind).toBe("connected");
    expect(connection?.kind === "connected" ? connection.viewerFeedback : undefined).toEqual({ rating, reason: null });
  });

  it("fails the whole connection response closed for malformed viewer feedback", () => {
    const payload = (viewerFeedback: unknown) => ({ connections: [{ ...activeConnection, viewerFeedback }], incoming: [], outgoing: [] });
    expect(adaptConnections(payload({ rating: "GREAT", reason: null }))).toBeNull();
    expect(adaptConnections(payload({ rating: "USEFUL" }))).toBeNull();
    expect(adaptConnections(payload({ rating: "USEFUL", reason: 42 }))).toBeNull();
    expect(adaptConnections({ connections: [{ ...activeConnection, viewerFeedback: undefined }], incoming: [], outgoing: [] })).toBeNull();
    expect(adaptViewerConnectionFeedback({ feedback: { rating: "USEFUL", reason: false } })).toBeNull();
  });

  it("requires every minimized connection field instead of inventing defaults", () => {
    const { connectedAt: _connectedAt, ...missingDate } = activeConnection;
    expect(_connectedAt).toBe("2026-09-29T10:00:00.000Z");
    expect(adaptConnections({ connections: [missingDate], incoming: [], outgoing: [] })).toBeNull();
    expect(adaptConnections({ connections: [{ ...activeConnection, relationshipType: "CONNECTION" }], incoming: [], outgoing: [] })).toBeNull();
    expect(adaptConnections({ connections: [{ ...activeConnection, conversation: { id: "conversation-1" } }], incoming: [], outgoing: [] })).toBeNull();
    expect(adaptConnections({ connections: [], incoming: undefined, outgoing: [] })).toBeNull();
  });

  it("keeps evidence coverage and pending consent separate from compatibility", () => {
    const [match] = adaptMatches([{ id: "match", score: 24, confidence: 0.22, evidenceCount: 1, algorithmVersion: "deterministic-v2", connectionState: "INCOMING_PENDING", candidate: { id: "peer", name: "Peer" } }]);
    expect(match).toMatchObject({ score: 24, confidence: 0.22, evidenceCount: 1, algorithmVersion: "deterministic-v2", connectionState: "INCOMING_PENDING" });
    const [invalid] = adaptMatches([{ confidence: NaN, evidenceCount: Infinity, candidate: { id: "peer" } }]);
    expect(invalid?.confidence).toBeUndefined();
    expect(invalid?.evidenceCount).toBeUndefined();
  });

  it("fails anonymous availability closed unless the server sends exact true", () => {
    const payload = (anonymousIntroductionAvailable: unknown) => [{
      id: "match", candidate: { id: "peer", name: "Peer" }, anonymousIntroductionAvailable,
    }];
    expect(adaptMatches(payload(true))[0]?.anonymousIntroductionAvailable).toBe(true);
    expect(adaptMatches(payload(false))[0]?.anonymousIntroductionAvailable).toBe(false);
    expect(adaptMatches(payload("true"))[0]?.anonymousIntroductionAvailable).toBe(false);
    expect(adaptMatches(payload(1))[0]?.anonymousIntroductionAvailable).toBe(false);
    expect(adaptMatches([{ id: "match", candidate: { id: "peer" } }])[0]?.anonymousIntroductionAvailable).toBe(false);
  });

  it("accepts only bounded anonymous request DTOs and projects no hidden identity fields", () => {
    const introductions = adaptAnonymousIntroductions({ introductions: [{
      id: "intro-1", status: "PENDING", relationshipType: "MENTORSHIP", sharedContext: "Discuss a product launch safely.",
      durationMinutes: 10, requestExpiresAt: "2026-10-01T12:00:00.000Z", direction: "RECEIVED",
      peerId: "must-not-leak", matchId: "must-not-leak", recipient: { name: "Hidden Person" },
    }, {
      id: "bad", status: "UNKNOWN", relationshipType: "MENTORSHIP", sharedContext: "Invalid status is rejected.",
      durationMinutes: 10, requestExpiresAt: "2026-10-01T12:00:00.000Z", direction: "RECEIVED",
    }] });
    expect(introductions).toHaveLength(1);
    expect(introductions[0]).toEqual({
      id: "intro-1", status: "PENDING", relationshipType: "MENTORSHIP", sharedContext: "Discuss a product launch safely.",
      durationMinutes: 10, requestExpiresAt: "2026-10-01T12:00:00.000Z", direction: "RECEIVED",
    });
    expect(JSON.stringify(introductions[0])).not.toMatch(/peer|match|Hidden Person/);
  });

  it("accepts every integral anonymous duration from 5 through 30 and rejects invalid context boundaries", () => {
    const request = (durationMinutes: unknown, sharedContext: string) => ({
      id: `intro-${String(durationMinutes)}-${sharedContext.length}`,
      status: "PENDING",
      relationshipType: "COLLABORATION",
      sharedContext,
      durationMinutes,
      requestExpiresAt: "2026-10-01T12:00:00.000Z",
      direction: "SENT",
    });

    const accepted = adaptAnonymousIntroductions({ introductions: [
      request(5, "  Exactly safe context.  "),
      request(7, "Seven minute context."),
      request(30, "Thirty minute context."),
    ] });
    expect(accepted.map((item) => item.durationMinutes)).toEqual([5, 7, 30]);
    expect(accepted[0]?.sharedContext).toBe("Exactly safe context.");

    expect(adaptAnonymousIntroductions({ introductions: [
      request(4, "A valid context."),
      request(31, "A valid context."),
      request(7.5, "A valid context."),
      request(7, "123456789"),
      request(7, "x".repeat(1_001)),
    ] })).toEqual([]);
  });

  it.each(["DIRECT", undefined])("uses only the projected peer photo for a direct conversation with kind %s", (kind) => {
    const [conversation] = adaptConversations({ conversations: [{
      id: "direct-photo", kind,
      participants: [
        { user: { id: "viewer", profile: { firstName: "Viewer", avatarUrl: "/api/media/viewer-photo" } } },
        { user: { id: "peer", profile: { firstName: "Sarah", lastName: "Chen", avatarUrl: "/api/media/peer-photo" } } },
      ],
    }] }, "viewer");
    expect(conversation).toMatchObject({ kind: "DIRECT", name: "Sarah Chen", initials: "SC", avatarUrl: "/api/media/peer-photo" });
  });

  it("selects the explicit non-viewer projection when privacy omits participant user IDs", () => {
    const [conversation] = adaptConversations({ conversations: [{
      id: "minimized-peer", kind: "DIRECT",
      participants: [
        { isViewer: true, user: { profile: { firstName: "My", lastName: "Account", avatarUrl: "/api/media/self" } } },
        { isViewer: false, user: { profile: { firstName: "Sarah", lastName: "Chen", headline: "Product designer", avatarUrl: "/api/media/peer" } } },
      ],
    }] }, "viewer");
    expect(conversation).toMatchObject({ name: "Sarah Chen", initials: "SC", headline: "Product designer", avatarUrl: "/api/media/peer" });
    expect(conversation?.peerId).toBeUndefined();
    expect(JSON.stringify(conversation)).not.toContain("/api/media/self");
  });

  it("honors explicit viewer identity flags instead of selecting an earlier unflagged participant", () => {
    const [conversation] = adaptConversations({ conversations: [{
      id: "explicit-peer", kind: "DIRECT",
      participants: [
        { user: { id: "unrelated", profile: { firstName: "Wrong", avatarUrl: "/wrong.png" } } },
        { isViewer: true, user: { id: "viewer", profile: { firstName: "Me" } } },
        { isViewer: false, user: { id: "peer", profile: { firstName: "Sarah", lastName: "Chen", avatarUrl: "/peer.png" } } },
      ],
    }] }, "viewer");
    expect(conversation).toMatchObject({ name: "Sarah Chen", peerId: "peer", avatarUrl: "/peer.png" });
    expect(JSON.stringify(conversation)).not.toContain("Wrong");
  });

  it("does not substitute the viewer's photo or an unflagged identity when an explicit peer is absent", () => {
    const [conversation] = adaptConversations({ conversations: [{
      id: "hidden-peer", kind: "DIRECT",
      participants: [
        { isViewer: true, user: { id: "viewer", profile: { firstName: "My", avatarUrl: "/self.png" } } },
        { user: { id: "ungranted", profile: { firstName: "Hidden", avatarUrl: "/hidden.png" } } },
      ],
    }] }, "viewer");
    expect(conversation).toMatchObject({ name: "Connection", avatarUrl: null });
    expect(conversation?.peerId).toBeUndefined();
    expect(JSON.stringify(conversation)).not.toContain("/self.png");
    expect(JSON.stringify(conversation)).not.toContain("/hidden.png");
  });

  it("skips legacy participants with no user ID instead of mistaking them for the peer", () => {
    const [conversation] = adaptConversations({ conversations: [{
      id: "legacy-minimized", kind: "DIRECT",
      participants: [
        { user: { profile: { firstName: "Unavailable" } } },
        { user: { id: "viewer", profile: { firstName: "Me" } } },
        { user: { id: "peer", profile: { firstName: "Sarah", lastName: "Chen" } } },
      ],
    }] }, "viewer");
    expect(conversation).toMatchObject({ name: "Sarah Chen", peerId: "peer" });
  });

  it.each([null, undefined, "", "  ", 42, {}, []])("keeps the direct peer photo unset for a missing, hidden, or invalid projection: %s", (avatarUrl) => {
    const [conversation] = adaptConversations({ conversations: [{
      id: "direct-hidden-photo", kind: "DIRECT", avatarUrl: "/private/conversation-photo",
      participants: [{
        avatarUrl: "/private/participant-photo",
        user: {
          id: "peer", avatarUrl: "/private/user-photo",
          profile: { firstName: "Sarah", lastName: "Chen", avatarUrl, profile: { avatarUrl: "/private/nested-photo" } },
        },
      }],
    }] }, "viewer");
    expect(conversation).toMatchObject({ initials: "SC", avatarUrl: null });
    expect(JSON.stringify(conversation)).not.toContain("/private/");
  });

  it("never substitutes an individual participant photo for a group identity", () => {
    const [conversation] = adaptConversations({ conversations: [{
      id: "group-photo", kind: "GROUP",
      participants: [{ user: { id: "peer", profile: { firstName: "Sarah", avatarUrl: "/api/media/peer-photo" } } }],
    }] }, "viewer");
    expect(conversation).toMatchObject({ kind: "GROUP", avatarUrl: null });
  });

  it("strictly adapts anonymous conversations before and after reveal without participant IDs", () => {
    const before = adaptConversations({ conversations: [{
      id: "anon-1", kind: "ANONYMOUS", status: "ACTIVE", title: "Discuss the launch plan", anonymousExpiresAt: "2026-10-01T12:00:00.000Z",
      identityRevealedAt: null, lastMessageAt: null, lastMessage: null, createdAt: "2026-10-01T11:50:00.000Z", unread: false, muted: false, mutedUntil: null, lastReadAt: null,
      participants: [
        { isViewer: true, anonymousLabel: "Azure Falcon", revealConsented: false, id: "hidden-own-id" },
        { isViewer: false, anonymousLabel: "Amber Cedar", userId: "hidden-peer-id", user: { id: "hidden-peer-id", name: "Hidden Person", avatarUrl: "/private/anonymous-photo", profile: { avatarUrl: "/private/nested-photo" } } },
      ],
    }] });
    expect(before[0]).toMatchObject({ id: "anon-1", anonymousOrigin: true, identityHidden: true, name: "Amber Cedar", revealConsented: false, status: "ACTIVE", avatarUrl: null });
    expect(JSON.stringify(before[0])).not.toMatch(/hidden-own-id|hidden-peer-id|Hidden Person|\/private\//);

    const after = adaptConversations({ conversations: [{
      id: "anon-2", kind: "ANONYMOUS", status: "ACTIVE", title: "Discuss the launch plan", anonymousExpiresAt: null,
      identityRevealedAt: "2026-10-01T12:00:00.000Z", lastMessageAt: null, lastMessage: null, createdAt: "2026-10-01T11:50:00.000Z", unread: false, muted: false, mutedUntil: null, lastReadAt: null,
      participants: [
        { isViewer: true, anonymousLabel: "Azure Falcon", revealConsented: true, user: { id: "viewer", name: "Viewer Person", avatarUrl: null, headline: "Founder" } },
        { isViewer: false, anonymousLabel: "Amber Cedar", revealConsented: true, user: { id: "peer", name: "Revealed Person", avatarUrl: "/avatar.png", headline: "Designer", email: "forbidden@example.com" } },
      ],
    }] });
    expect(after[0]).toMatchObject({ id: "anon-2", anonymousOrigin: true, identityHidden: false, name: "Revealed Person", peerId: "peer", avatarUrl: "/avatar.png", headline: "Designer" });
    expect(JSON.stringify(after[0])).not.toContain("forbidden@example.com");
  });

  it("rejects malformed anonymous conversation timestamps and last-message projections", () => {
    const base = {
      id: "anon-strict", kind: "ANONYMOUS", status: "ACTIVE", title: "Discuss a bounded collaboration",
      anonymousExpiresAt: "2026-10-01T12:00:00.000Z", identityRevealedAt: null,
      lastMessageAt: null, lastMessage: null, createdAt: "2026-10-01T11:50:00.000Z",
      unread: false, muted: false, mutedUntil: null, lastReadAt: null,
      participants: [
        { isViewer: true, anonymousLabel: "Azure Falcon", revealConsented: false },
        { isViewer: false, anonymousLabel: "Amber Cedar" },
      ],
    };
    expect(adaptConversations({ conversations: [{ ...base, lastMessageAt: "not-a-date" }] })).toEqual([]);
    expect(adaptConversations({ conversations: [{ ...base, lastMessage: { id: "partial", body: "Missing safe fields" } }] })).toEqual([]);
    expect(adaptConversations({ conversations: [{ ...base, lastMessageAt: undefined }] })).toEqual([]);
    expect(adaptConversations({ conversations: [{ ...base, anonymousExpiresAt: undefined }] })).toEqual([]);
    expect(adaptConversations({ conversations: [{ ...base, identityRevealedAt: undefined }] })).toEqual([]);
    const { mutedUntil: _omittedMutedUntil, ...withoutMutedUntil } = base;
    const { lastReadAt: _omittedLastReadAt, ...withoutLastReadAt } = base;
    expect(_omittedMutedUntil).toBeNull();
    expect(_omittedLastReadAt).toBeNull();
    expect(adaptConversations({ conversations: [withoutMutedUntil] })).toEqual([]);
    expect(adaptConversations({ conversations: [{ ...base, mutedUntil: "not-a-date" }] })).toEqual([]);
    expect(adaptConversations({ conversations: [withoutLastReadAt] })).toEqual([]);
    expect(adaptConversations({ conversations: [{ ...base, lastReadAt: "not-a-date" }] })).toEqual([]);
    expect(adaptConversations({ conversations: [{ ...base, lastMessageAt: "2026-10-01T11:59:00.000Z", lastMessage: {
      id: "message", conversationId: "another-thread", type: "TEXT", body: "Wrong thread preview", createdAt: "2026-10-01T11:59:00.000Z",
      editedAt: null, replyToId: null, mine: false, reactions: [], attachments: [],
    } }] })).toEqual([]);
  });

  it("uses the anonymous message mine grant and never depends on an omitted sender ID", () => {
    const messages = adaptConversationMessages({ messages: [{
      id: "message-1", conversationId: "anon-1", type: "TEXT", body: "A safe anonymous message", createdAt: "2026-10-01T12:00:00.000Z",
      editedAt: null, replyToId: null, mine: true, reactions: [{ emoji: "👍", mine: false, createdAt: "2026-10-01T12:01:00.000Z" }], attachments: [],
    }] }, "viewer", true);
    expect(messages[0]).toMatchObject({ id: "message-1", mine: true, body: "A safe anonymous message" });
    expect(JSON.stringify(messages[0])).not.toMatch(/senderId|userId/);
    expect(adaptConversationMessages({ messages: [{ id: "bad", conversationId: "anon-1", type: "TEXT", body: "Missing mine", createdAt: "2026-10-01T12:00:00.000Z" }] }, "viewer", true)).toEqual([]);
    expect(adaptConversationMessages({ messages: [{
      id: "wrong-thread", conversationId: "anon-2", type: "TEXT", body: "Wrong thread", createdAt: "2026-10-01T12:00:00.000Z",
      editedAt: null, replyToId: null, mine: false, reactions: [], attachments: [],
    }] }, "viewer", true, "anon-1")).toEqual([]);
  });
  it("preserves waiting-list status and distinguishes unlimited capacity from a full event", () => {
    const [event] = adaptEvents({ events: [{ id: "event-1", capacity: null, attendees: [{ status: "WAITLISTED" }], _count: { attendees: 6 } }] });
    expect(event).toMatchObject({ rsvpStatus: "WAITLISTED", attending: false, unlimited: true, attendees: 6 });
  });
  it("preserves a saved match so the UI does not offer the mutation twice", () => {
    const [match] = adaptMatches({
      matches: [{
        id: "match-1",
        status: "SAVED",
        score: 91.6,
        candidate: { id: "person-1", name: "Sarah Chen", skills: ["Product design"] },
      }],
    });

    expect(match).toMatchObject({
      id: "match-1",
      receiverId: "person-1",
      matchStatus: "SAVED",
      score: 92,
    });
  });

  it("preserves only the explicitly projected candidate photo for recommendation cards", () => {
    const [visible, hidden] = adaptMatches({ matches: [
      { id: "visible", candidate: { id: "person-1", name: "Taylor Designer", avatarUrl: "/api/uploads/avatar/taylor" } },
      { id: "hidden", candidate: { id: "person-2", name: "Private member", avatarUrl: null, profile: { avatarUrl: "/private/photo" } } },
    ] });
    expect(visible?.avatarUrl).toBe("/api/uploads/avatar/taylor");
    expect(hidden?.avatarUrl).toBeUndefined();
  });

  it.each([undefined, "", 42, {}, []])("keeps initials when the projected candidate photo is invalid: %s", (avatarUrl) => {
    const [match] = adaptMatches([{ id: "match", candidate: { id: "person", name: "Taylor Designer", avatarUrl } }]);
    expect(match?.avatarUrl).toBeUndefined();
    expect(match?.initials).toBe("TD");
  });

  it("marks the viewer's own opportunity and handles an invalid deadline honestly", () => {
    const [opportunity] = adaptOpportunities({
      opportunities: [{
        id: "opportunity-1",
        title: "Founding engineer",
        deadline: "not-a-date",
        creator: { id: "viewer-1", profile: { firstName: "Aravind" } },
      }],
    }, "viewer-1");

    expect(opportunity).toMatchObject({
      owner: true,
      organization: "Aravind",
      deadline: "Deadline not available",
    });
  });

  it("uses only returned opportunity match reasons and explicit budget amounts", () => {
    const [opportunity] = adaptOpportunities([{ id: "funded-project", matchScore: 82.6, why: [" Matches your React experience ", "", null, "Fits your remote-work preference", "Matches your React experience"], budgetMin: "1250.50", budgetMax: "4000", currency: "inr" }]);
    expect(opportunity).toMatchObject({ match: 83, reasons: ["Matches your React experience", "Fits your remote-work preference"], budget: "INR 1,250.5–4,000" });
    expect(adaptOpportunities([{ id: "sparse" }])[0]).toMatchObject({ match: 0, reasons: [], budget: undefined });
  });

  it.each([
    [{ budgetMin: 0, budgetMax: "0", currency: "USD" }, "USD 0"],
    [{ budgetMin: 1500, currency: "EUR" }, "From EUR 1,500"],
    [{ budgetMax: "450.25", currency: "USD" }, "Up to USD 450.25"],
    [{ budgetMin: "200" }, "From 200 (currency not specified)"],
    [{ budgetMin: "", budgetMax: null }, undefined],
    [{ budgetMin: "free", budgetMax: -4 }, undefined],
    [{ budgetMin: 500, budgetMax: 300, currency: "USD" }, undefined],
    [{ budgetMin: Number.POSITIVE_INFINITY }, undefined],
  ])("formats actual opportunity budgets without inventing missing amounts: %j", (fields, expected) => {
    expect(adaptOpportunities([{ id: "budget", ...fields }])[0]?.budget).toBe(expected);
  });

  it("bounds opportunity relevance scores to their displayed percentage range", () => {
    expect(adaptOpportunities([{ matchScore: 150 }, { matchScore: -10 }, { matchScore: Number.NaN }]).map(({ match }) => match)).toEqual([100, 0, 0]);
  });

  it("distinguishes pending Circle access from active membership", () => {
    const [pending] = adaptCircles({ circles: [{ id: "circle-1", name: "Private builders", members: [{ status: "PENDING" }] }] });
    const [active] = adaptCircles({ circles: [{ id: "circle-2", name: "Open builders", members: [{ status: "ACTIVE" }] }] });

    expect(pending).toMatchObject({ membershipStatus: "PENDING", joined: false });
    expect(active).toMatchObject({ membershipStatus: "ACTIVE", joined: true });
  });

  it("accepts only the private image DTO and preserves ordered accessible attachments", () => {
    const base = {
      id: "message-image", conversationId: "conversation-1", senderId: "viewer", type: "IMAGE", body: "Architecture",
      sanitizedBody: "Architecture", createdAt: "2026-10-01T12:00:00.000Z", editedAt: null, replyToId: null,
      reactions: [], sender: { profile: { firstName: "Viewer", lastName: "Member" } },
    };
    const attachment = {
      id: "opaque-object", url: "/api/media/opaque-object", mimeType: "image/webp", fileName: "shared-image.webp",
      sizeBytes: 1234, width: 640, height: 480, altText: "Architecture diagram", position: 0,
    };
    expect(adaptConversationMessages({ messages: [{ ...base, attachments: [attachment] }] }, "viewer")[0]).toMatchObject({
      type: "IMAGE", attachments: [attachment],
    });
    expect(adaptConversationMessages({ messages: [{ ...base, attachments: [{ ...attachment, objectKey: "private/secret.webp" }] }] }, "viewer")).toEqual([]);
  });
});
