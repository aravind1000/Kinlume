import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  appendEngagementEvents: vi.fn(),
  createNotificationWithEvent: vi.fn(),
}));

vi.mock("@/server/services/engagement-outbox", () => ({
  appendEngagementEvents: mocks.appendEngagementEvents,
  createNotificationWithEvent: mocks.createNotificationWithEvent,
}));

import {
  appendAnonymousConversationEvents,
  appendAnonymousIntroductionEvents,
} from "@/server/services/anonymous-introduction-service";

describe("anonymous lifecycle engagement events", () => {
  const tx = {} as Prisma.TransactionClient;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.appendEngagementEvents.mockResolvedValue([]);
  });

  it("writes actor-less introduction events with only the strict redacted payload", async () => {
    await appendAnonymousIntroductionEvents(tx, {
      action: "expired",
      introductionId: "introduction-1",
      conversationId: "conversation-1",
      recipientIds: ["member-b", "member-a", "member-b"],
    });

    const events = mocks.appendEngagementEvents.mock.calls[0]?.[1] as Array<Record<string, unknown>>;
    expect(events).toHaveLength(2);
    for (const event of events) expect(event).toMatchObject({
      actorId: null,
      type: "ANONYMOUS_INTRODUCTION_UPDATED",
      sourceType: "ANONYMOUS_INTRODUCTION",
      sourceId: "introduction-1",
      payload: { anonymousIntroductionId: "introduction-1", conversationId: "conversation-1" },
    });
    expect(events.every(({ idempotencyKey }) => typeof idempotencyKey === "string" && !idempotencyKey.includes("member-"))).toBe(true);
  });

  it("writes actor-less legacy conversation events without participant identity data", async () => {
    await appendAnonymousConversationEvents(tx, {
      action: "blocked",
      conversationId: "conversation-legacy",
      recipientIds: ["member-a", "member-b"],
    });

    const events = mocks.appendEngagementEvents.mock.calls[0]?.[1] as Array<Record<string, unknown>>;
    expect(events).toHaveLength(2);
    for (const event of events) expect(event).toMatchObject({
      actorId: null,
      type: "ANONYMOUS_CONVERSATION_UPDATED",
      sourceType: "CONVERSATION",
      sourceId: "conversation-legacy",
      payload: { conversationId: "conversation-legacy" },
    });
    expect(events.every(({ idempotencyKey }) => typeof idempotencyKey === "string" && !idempotencyKey.includes("member-"))).toBe(true);
  });
});
