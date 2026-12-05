import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  viewer: vi.fn(), matches: vi.fn(), feedback: vi.fn(), usage: vi.fn(), bonuses: vi.fn(),
  requests: vi.fn(), connections: vi.fn(), metering: vi.fn(), transaction: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  user: { findFirst: mocks.viewer }, match: { findMany: mocks.matches },
  connectionFeedback: { findMany: mocks.feedback }, usageRecord: { findUnique: mocks.usage },
  referral: { count: mocks.bonuses }, connectionRequest: { groupBy: mocks.requests },
  connection: { findMany: mocks.connections }, $transaction: mocks.transaction,
} }));
vi.mock("@/server/services/usage-service", () => ({ consumeUsageWithClient: mocks.metering }));
vi.mock("@/server/services/billing-entitlements", () => ({ resolveMeteredBillingPlan: async () => "FREE" }));
vi.mock("@/server/services/moderation-projection-service", () => ({
  moderationExcludedUserIds: async () => new Set(["moderated-peer"]),
  activeRestrictionSet: async () => ({ ids: () => new Set<string>(), has: () => false }),
}));

import { listSavedMatches } from "@/server/services/matching-service";

function person(id: string) {
  return {
    id, planCode: "FREE", discoveryMode: "VISIBLE",
    profile: { firstName: "Saved", lastName: id }, profilePrivacy: [],
    preference: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", relationshipTypes: [], communicationModes: [] },
    goals: [], skills: [], interests: [], needs: [], offers: [], intents: [],
  };
}

const saved = (candidateId: string) => ({ id: `match-${candidateId}`, userId: "viewer", candidateId, status: "SAVED", candidate: person(candidateId) });

describe("saved match viewer-relative connection state", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.viewer.mockResolvedValue(person("viewer"));
    mocks.matches.mockResolvedValue([]);
    mocks.feedback.mockResolvedValue([]);
    mocks.usage.mockResolvedValue({ quantity: 2 });
    mocks.bonuses.mockResolvedValue(0);
    mocks.requests.mockResolvedValue([]);
    mocks.connections.mockResolvedValue([]);
  });

  it("projects all states from two bounded authorized-pair lookups without returning relationship records", async () => {
    const candidates = ["available", "outgoing", "incoming", "connected"];
    mocks.matches.mockResolvedValue(candidates.map(saved));
    mocks.requests.mockResolvedValue([
      { senderId: "viewer", receiverId: "outgoing" },
      { senderId: "incoming", receiverId: "viewer" },
      { senderId: "viewer", receiverId: "connected" },
    ]);
    mocks.connections.mockResolvedValue([{ userAId: "connected", userBId: "viewer" }]);
    const result = await listSavedMatches("viewer", 20);
    expect(result.matches.map(({ candidateId, connectionState }) => ({ candidateId, connectionState }))).toEqual([
      { candidateId: "available", connectionState: "AVAILABLE" },
      { candidateId: "outgoing", connectionState: "OUTGOING_PENDING" },
      { candidateId: "incoming", connectionState: "INCOMING_PENDING" },
      { candidateId: "connected", connectionState: "CONNECTED" },
    ]);
    expect(mocks.requests).toHaveBeenCalledExactlyOnceWith({
      by: ["senderId", "receiverId"],
      where: { status: "PENDING", OR: [{ senderId: "viewer", receiverId: { in: candidates } }, { receiverId: "viewer", senderId: { in: candidates } }] },
      orderBy: [{ senderId: "asc" }, { receiverId: "asc" }], take: 8,
    });
    expect(mocks.connections).toHaveBeenCalledExactlyOnceWith({
      where: { status: "ACTIVE", OR: [{ userAId: "viewer", userBId: { in: candidates } }, { userBId: "viewer", userAId: { in: candidates } }] },
      select: { userAId: true, userBId: true }, take: 8,
    });
    for (const match of result.matches) {
      expect(match).not.toHaveProperty("requests");
      expect(match).not.toHaveProperty("connection");
      expect(match).not.toHaveProperty("senderId");
      expect(match).not.toHaveProperty("userAId");
    }
    expect(result.usage.used).toBe(2);
    expect(mocks.matches).toHaveBeenCalledOnce();
    expect(mocks.metering).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("preserves visibility and safety filtering before querying relationship states", async () => {
    mocks.matches.mockResolvedValue([saved("authorized-peer")]);
    await listSavedMatches("viewer", 500);
    expect(mocks.matches).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: "viewer", status: "SAVED", candidate: expect.objectContaining({
        status: "ACTIVE", discoverable: true, discoveryMode: "VISIBLE", id: { notIn: ["moderated-peer"] },
        preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } },
        initiatedBlocks: { none: { blockedId: "viewer" } }, receivedBlocks: { none: { blockerId: "viewer" } },
      }) }), take: 200,
    }));
    expect(mocks.requests.mock.calls[0]?.[0].where.OR).toEqual([
      { senderId: "viewer", receiverId: { in: ["authorized-peer"] } },
      { receiverId: "viewer", senderId: { in: ["authorized-peer"] } },
    ]);
  });

  it.each(["VISIBLE", "OPTED_OUT"])("skips relationship reads for an empty %s collection", async (discoveryMode) => {
    mocks.viewer.mockResolvedValue({ ...person("viewer"), discoveryMode });
    expect((await listSavedMatches("viewer")).matches).toEqual([]);
    expect(mocks.requests).not.toHaveBeenCalled();
    expect(mocks.connections).not.toHaveBeenCalled();
    if (discoveryMode === "OPTED_OUT") expect(mocks.matches).not.toHaveBeenCalled();
  });

  it("prefers incoming review for legacy two-way pending requests regardless of returned order", async () => {
    mocks.matches.mockResolvedValue([saved("peer")]);
    for (const requests of [
      [{ senderId: "viewer", receiverId: "peer" }, { senderId: "peer", receiverId: "viewer" }],
      [{ senderId: "peer", receiverId: "viewer" }, { senderId: "viewer", receiverId: "peer" }],
    ]) {
      mocks.requests.mockResolvedValue(requests);
      expect((await listSavedMatches("viewer")).matches[0]?.connectionState).toBe("INCOMING_PENDING");
    }
  });
});
