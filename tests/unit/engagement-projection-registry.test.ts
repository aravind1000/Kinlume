import { describe, expect, it } from "vitest";
import {
  engagementEventSourceTypes,
  engagementEventTypes,
} from "@/server/services/engagement-outbox";
import {
  durableInvalidationTypes,
  engagementProjectionRegistry,
  projectEngagementInvalidation,
} from "@/server/services/engagement-projection-registry";

describe("engagement projection registry", () => {
  it("registers every produced event and only the closed invalidation vocabulary", () => {
    expect(Object.keys(engagementProjectionRegistry).sort()).toEqual([...engagementEventTypes].sort());
    expect(new Set(Object.values(engagementProjectionRegistry))).toEqual(new Set(durableInvalidationTypes));
  });

  it("projects every registered event/source combination without private source data", () => {
    for (const eventType of engagementEventTypes) {
      for (const sourceType of engagementEventSourceTypes[eventType]) {
        const projection = projectEngagementInvalidation({
          id: `event-${eventType.toLowerCase()}`,
          eventType,
          sourceType,
          sourceId: "private-source-id",
          actorId: "private-actor-id",
          payload: { body: "private message body", person: "private name" },
        }, true);
        expect(projection).toEqual({
          id: `event-${eventType.toLowerCase()}`,
          type: engagementProjectionRegistry[eventType],
        });
        expect(JSON.stringify(projection)).not.toMatch(/private|sourceId|actorId|payload|body|person/);
      }
    }
  });

  it("fails closed for unauthorized, unknown, and mismatched records", () => {
    const base = {
      id: "event-1",
      eventType: "MESSAGE_CREATED",
      sourceType: "MESSAGE",
      sourceId: "message-1",
      actorId: "user-2",
      payload: {},
    };
    expect(projectEngagementInvalidation(base, false)).toBeNull();
    expect(projectEngagementInvalidation({ ...base, eventType: "UNKNOWN_EVENT" }, true)).toBeNull();
    expect(projectEngagementInvalidation({ ...base, sourceType: "USER" }, true)).toBeNull();
    expect(projectEngagementInvalidation({ ...base, id: "" }, true)).toBeNull();
  });
});
