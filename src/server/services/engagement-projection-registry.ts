import {
  engagementEventSourceTypes,
  engagementEventTypes,
  type EngagementEventType,
  type EngagementSourceType,
} from "./engagement-outbox";

export const durableInvalidationTypes = [
  "notifications.changed",
  "connections.changed",
  "conversation.changed",
  "constellation.changed",
  "circle.changed",
  "event.changed",
  "opportunity.changed",
  "resource.revoked",
] as const;

export type DurableInvalidationType = (typeof durableInvalidationTypes)[number];

export const engagementProjectionRegistry = {
  AUTH_VERIFICATION_REQUESTED: "notifications.changed",
  AUTH_PASSWORD_RESET_REQUESTED: "notifications.changed",
  CONNECTION_REQUESTED: "connections.changed",
  CONNECTION_ACCEPTED: "connections.changed",
  MESSAGE_CREATED: "conversation.changed",
  MESSAGE_UPDATED: "conversation.changed",
  MESSAGE_DELETED: "conversation.changed",
  MESSAGE_REACTION_CHANGED: "conversation.changed",
  CONVERSATION_HISTORY_CLEARED: "conversation.changed",
  ANONYMOUS_MESSAGE_CREATED: "conversation.changed",
  ANONYMOUS_MESSAGE_UPDATED: "conversation.changed",
  ANONYMOUS_MESSAGE_DELETED: "conversation.changed",
  ANONYMOUS_MESSAGE_REACTION_CHANGED: "conversation.changed",
  ANONYMOUS_INTRODUCTION_REQUESTED: "connections.changed",
  ANONYMOUS_INTRODUCTION_UPDATED: "connections.changed",
  ANONYMOUS_CONVERSATION_UPDATED: "conversation.changed",
  OPPORTUNITY_CREATED: "opportunity.changed",
  OPPORTUNITY_UPDATED: "opportunity.changed",
  OPPORTUNITY_APPLICATION_CREATED: "opportunity.changed",
  OPPORTUNITY_APPLICATION_UPDATED: "opportunity.changed",
  CIRCLE_MEMBERSHIP_CHANGED: "circle.changed",
  CIRCLE_ACTIVITY_CREATED: "circle.changed",
  EVENT_UPDATED: "event.changed",
  EVENT_CANCELLED: "event.changed",
  EVENT_RSVP_CHANGED: "event.changed",
  CONSTELLATION_INVITATION_CREATED: "constellation.changed",
  CONSTELLATION_INVITATION_UPDATED: "constellation.changed",
  CONSTELLATION_MESSAGE_CREATED: "constellation.changed",
  REFERRAL_INVITATION_CREATED: "notifications.changed",
  MODERATION_NOTICE_CREATED: "resource.revoked",
} as const satisfies Record<EngagementEventType, DurableInvalidationType>;

type ProjectionRecord = Readonly<{
  id: unknown;
  eventType: unknown;
  sourceType: unknown;
  sourceId?: unknown;
  actorId?: unknown;
  payload?: unknown;
}>;

export type DurableInvalidation = Readonly<{
  id: string;
  type: DurableInvalidationType;
}>;

const safeEventId = /^[A-Za-z0-9_-]{1,191}$/;

/**
 * Convert a currently-authorized durable row into the only shape permitted on
 * the member stream. Authorization is deliberately supplied by the caller so
 * it can be re-evaluated immediately before projection. Unknown contracts are
 * skipped without revealing that a row exists.
 */
export function projectEngagementInvalidation(record: ProjectionRecord, authorized: boolean): DurableInvalidation | null {
  if (!authorized || typeof record.id !== "string" || !safeEventId.test(record.id)) return null;
  if (typeof record.eventType !== "string" || !engagementEventTypes.includes(record.eventType as EngagementEventType)) return null;
  if (typeof record.sourceType !== "string") return null;
  const eventType = record.eventType as EngagementEventType;
  const allowedSources = engagementEventSourceTypes[eventType] as readonly EngagementSourceType[];
  if (!allowedSources.includes(record.sourceType as EngagementSourceType)) return null;
  return { id: record.id, type: engagementProjectionRegistry[eventType] };
}
