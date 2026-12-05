/** Inbox filters deliberately group related delivery types, not private metadata. */
export const notificationInboxCategories = {
  connections: ["NEW_MATCH", "CONNECTION_REQUEST", "CONNECTION_ACCEPTED"],
  opportunities: ["OPPORTUNITY_MATCH"],
  community: ["CIRCLE_ACTIVITY", "CONSTELLATION_INVITE"],
  events: ["EVENT_REMINDER"],
  system: ["AI_RECOMMENDATION", "SYSTEM"],
} as const;

export type NotificationInboxCategory = "all" | keyof typeof notificationInboxCategories;
