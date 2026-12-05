import type { ModerationSubjectType } from "@prisma/client";

export const moderationSubjectTypes = [
  "USER", "PROFILE", "PROFILE_GRAPH", "CONNECTION_REQUEST", "ANONYMOUS_INTRODUCTION", "CONVERSATION",
  "MESSAGE", "POST", "POST_COMMENT", "NEED", "OFFER", "EXPERT_PROFILE", "JOURNEY", "JOURNEY_POST",
  "OPPORTUNITY", "OPPORTUNITY_APPLICATION", "CIRCLE", "CIRCLE_POST", "CIRCLE_COMMENT", "EVENT",
  "CONSTELLATION", "CONSTELLATION_MESSAGE", "CONSTELLATION_TASK", "CONSTELLATION_NOTES", "STORAGE_OBJECT",
] as const satisfies readonly ModerationSubjectType[];

export const moderatedMutationInventory = Object.freeze({
  "anonymous-introductions": ["/api/anonymous-introductions", "/server/anonymous-introduction-service"],
  "circles-events": ["/api/circles", "/api/events", "/server/community-service"],
  connections: ["/api/connections", "/server/connection-service"],
  constellations: ["/api/constellations", "/server/constellation-service"],
  "journeys-social": ["/api/journeys", "/api/posts", "/server/social-service"],
  signals: ["/api/feed", "/api/posts", "/api/post-comments", "/server/feed-service"],
  messages: ["/api/conversations/messages", "/server/messaging-service"],
  "needs-offers-experts": ["/api/needs", "/api/offers", "/api/experts"],
  "onboarding-profile-graph": ["/api/onboarding", "/api/profile/graph"],
  "opportunities-applications": ["/api/opportunities", "/server/opportunity-service"],
  profiles: ["/api/me", "/server/profile-service"],
  reports: ["/api/reports", "/server/moderation-service"],
  "upload-metadata": ["/api/uploads", "/server/storage-service"],
} as const);

type SurfaceInventory = Readonly<{ key: string; files: readonly string[] }>;

/**
 * Source-backed launch inventory. A new UGC entry point is not complete until
 * it is added here and routed through the evaluate + atomic commit contract.
 * Reports are deliberately listed as ungated: safety reporting must survive a
 * moderation-provider outage.
 */
export const moderatedMutationSurfaces = Object.freeze([
  { key: "profile.update", files: ["src/server/services/profile-service.ts"] },
  { key: "onboarding.complete", files: ["src/server/services/profile-service.ts"] },
  { key: "connection.request.create", files: ["src/server/services/connection-service.ts"] },
  { key: "connection.introduction.update", files: ["src/server/services/connection-service.ts"] },
  { key: "connection.introduction.send", files: ["src/server/services/connection-service.ts"] },
  { key: "anonymous-introduction.create", files: ["src/server/services/anonymous-introduction-service.ts"] },
  { key: "message.create", files: ["src/server/services/messaging-service.ts"] },
  { key: "message.update", files: ["src/server/services/messaging-service.ts"] },
  { key: "need.upsert", files: ["src/server/services/social-service.ts", "src/server/services/profile-service.ts"] },
  { key: "offer.upsert", files: ["src/server/services/social-service.ts", "src/server/services/profile-service.ts"] },
  { key: "expert-profile.upsert", files: ["src/server/services/social-service.ts"] },
  { key: "journey.create", files: ["src/server/services/journey-service.ts"] },
  { key: "journey.update", files: ["src/server/services/journey-service.ts"] },
  { key: "journey-post.create", files: ["src/server/services/journey-service.ts"] },
  { key: "journey-post.update", files: ["src/server/services/journey-service.ts"] },
  { key: "signal.create", files: ["src/server/services/feed-service.ts"] },
  { key: "signal.update", files: ["src/server/services/feed-service.ts"] },
  { key: "signal.repost", files: ["src/server/services/feed-service.ts"] },
  { key: "signal-comment.create", files: ["src/server/services/feed-service.ts"] },
  { key: "signal-comment.update", files: ["src/server/services/feed-service.ts"] },
  { key: "opportunity.create", files: ["src/server/services/opportunity-service.ts"] },
  { key: "opportunity.update", files: ["src/server/services/opportunity-service.ts"] },
  { key: "opportunity-application.create", files: ["src/server/services/opportunity-service.ts"] },
  { key: "opportunity.extract", files: ["src/app/api/opportunities/extract/route.ts"] },
  { key: "circle.create", files: ["src/server/services/community-service.ts"] },
  { key: "circle-post.create", files: ["src/server/services/community-service.ts"] },
  { key: "circle-comment.create", files: ["src/server/services/community-service.ts"] },
  { key: "event.create", files: ["src/server/services/community-service.ts"] },
  { key: "event.update", files: ["src/server/services/community-service.ts"] },
  { key: "human-compiler.propose", files: ["src/server/services/agent-service.ts"] },
  { key: "constellation.create", files: ["src/server/services/constellation-service.ts"] },
  { key: "constellation-message.create", files: ["src/server/services/constellation-service.ts"] },
  { key: "constellation-task.create", files: ["src/server/services/constellation-service.ts"] },
  { key: "constellation-notes.update", files: ["src/server/services/constellation-service.ts"] },
  { key: "profile-avatar.replace", files: ["src/server/services/private-media-service.ts"] },
  { key: "message-image.stage", files: ["src/server/services/private-media-service.ts"] },
  { key: "signal-image.stage", files: ["src/server/services/feed-media-service.ts"] },
  { key: "message-attachment-alt-text.attach", files: ["src/server/services/messaging-service.ts"] },
  { key: "report.create-ungated", files: ["src/server/services/moderation-service.ts"] },
] as const satisfies readonly SurfaceInventory[]);

/** Every member-facing projection family that must consume active restrictions. */
export const moderatedProjectionSurfaces = Object.freeze([
  { key: "profiles", files: ["src/server/services/profile-service.ts"] },
  { key: "discovery-and-matches", files: ["src/server/services/matching-service.ts"] },
  { key: "messages", files: ["src/server/services/messaging-service.ts"] },
  { key: "social-and-journeys", files: ["src/server/services/social-service.ts", "src/server/services/journey-service.ts"] },
  { key: "signals", files: ["src/server/services/feed-service.ts"] },
  { key: "opportunities", files: ["src/server/services/opportunity-service.ts"] },
  { key: "circles-and-events", files: ["src/server/services/community-service.ts"] },
  { key: "constellations", files: ["src/server/services/constellation-service.ts"] },
  { key: "search", files: ["src/server/services/search-service.ts"] },
  { key: "agent", files: ["src/server/services/agent-service.ts", "src/server/services/agent-retrieval.ts", "src/server/services/search-service.ts"] },
  { key: "notifications", files: ["src/app/api/notifications/route.ts"] },
  { key: "durable-stream", files: ["src/server/services/event-stream-service.ts"] },
  { key: "private-media", files: ["src/server/services/private-media-service.ts", "src/server/services/feed-media-service.ts"] },
] as const satisfies readonly SurfaceInventory[]);

export type RestrictionProjection = Readonly<{
  subjectType: ModerationSubjectType;
  subjectId: string;
  active: boolean;
}>;

export function shouldProjectModeratedSubject(
  subjectType: ModerationSubjectType,
  subjectId: string,
  restrictions: readonly RestrictionProjection[],
): boolean {
  return !restrictions.some((restriction) => restriction.active && restriction.subjectType === subjectType && restriction.subjectId === subjectId);
}
