"use client";

import { createContext } from "react";

export const engagementInvalidationTypes = [
  "reset",
  "notifications.changed",
  "connections.changed",
  "conversation.changed",
  "constellation.changed",
  "circle.changed",
  "event.changed",
  "opportunity.changed",
  "resource.revoked",
] as const;

export type EngagementInvalidationType = (typeof engagementInvalidationTypes)[number];
export type EngagementStreamStatus = "idle" | "connecting" | "live" | "fallback" | "paused" | "signed-out";
export type EngagementInvalidation = Readonly<{ type: EngagementInvalidationType; id?: string }>;
export type EngagementListener = (event: EngagementInvalidation) => void;

export type EngagementStreamValue = Readonly<{
  status: EngagementStreamStatus;
  fallbackActive: boolean;
  typingIndicators: readonly string[];
  onlineUserIds: ReadonlySet<string>;
  setConversationScope: (conversationId: string | null) => void;
  subscribe: (type: EngagementInvalidationType, listener: EngagementListener) => () => void;
  refreshPresence: (userIds: readonly string[]) => Promise<void>;
}>;

const defaultValue: EngagementStreamValue = {
  status: "fallback",
  fallbackActive: true,
  typingIndicators: [],
  onlineUserIds: new Set(),
  setConversationScope: () => undefined,
  subscribe: () => () => undefined,
  refreshPresence: async () => undefined,
};

export const EngagementStreamContext = createContext<EngagementStreamValue>(defaultValue);
