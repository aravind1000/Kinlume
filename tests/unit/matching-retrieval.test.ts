import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { MatchingGraphUser } from "@/server/services/matching-graph";

const db = vi.hoisted(() => ({ count: vi.fn(), findMany: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { user: db } }));

import { matchingRetrievalLanes, retrieveMatchingCandidates } from "@/server/services/matching-retrieval";
import { matchingGraphInclude } from "@/server/services/matching-graph";

function viewer(values: { goals?: string[]; needs?: string[]; skills?: string[]; offers?: string[]; interests?: string[] } = {}): MatchingGraphUser {
  return {
    id: "viewer", profile: null, profilePrivacy: [], preference: null, intents: [],
    goals: (values.goals ?? []).map((name, index) => ({ goalId: `goal-${index}`, goal: { name } })),
    needs: (values.needs ?? []).map((name) => ({ need: { name } })),
    skills: (values.skills ?? []).map((name) => ({ skill: { name } })),
    offers: (values.offers ?? []).map((name) => ({ offer: { name } })),
    interests: (values.interests ?? []).map((name, index) => ({ interestId: `interest-${index}`, interest: { name } })),
  } as unknown as MatchingGraphUser;
}
const base: Prisma.UserWhereInput = {
  id: { notIn: ["viewer", "unsafe"] }, status: "ACTIVE", discoverable: true,
  preference: { is: { messagingPermission: "REQUESTS", defaultProfileVisibility: { not: "PRIVATE" } } },
  initiatedBlocks: { none: { blockedId: "viewer" } }, receivedBlocks: { none: { blockerId: "viewer" } },
};
const now = new Date("2026-10-03T12:00:00Z");

beforeEach(() => { vi.clearAllMocks(); db.count.mockResolvedValue(0); db.findMany.mockResolvedValue([]); });

describe("bounded evidence-focused matching retrieval", () => {
  it("retrieves equivalent interest names across different catalog IDs using reviewed aliases", () => {
    const lanes = matchingRetrievalLanes(viewer({ interests: ["Artificial intelligence"] }), 10);
    const interest = lanes.find(({ key }) => key === "interests")!;
    expect(interest.where).toMatchObject({ interests: { some: { visibility: { in: ["PUBLIC", "MATCHING_ONLY"] } } } });
    const serialized = JSON.stringify(interest.where);
    expect(serialized).toContain('"interestId":{"in":["interest-0"]}');
    expect(serialized.toLowerCase()).toContain('"contains":"ai"');
    expect(serialized).toContain('"contains":"Artificial intelligence"');
  });

  it("keeps exact goal IDs while widening reversible need and capability aliases", () => {
    const lanes = matchingRetrievalLanes(viewer({ goals: ["Launch startup"], needs: ["K8s"], skills: ["Backend"] }), 10);
    expect(JSON.stringify(lanes.find(({ key }) => key === "goals")!.where)).toContain('"goalId":{"in":["goal-0"]}');
    expect(JSON.stringify(lanes.find(({ key }) => key === "needs")!.where).toLowerCase()).toContain('"contains":"kubernetes"');
    expect(JSON.stringify(lanes.find(({ key }) => key === "abilities")!.where)).toContain('"contains":"back-end"');
    for (const lane of lanes) {
      expect(JSON.stringify(lane.where)).toContain('"PUBLIC","MATCHING_ONLY"');
      if (lane.key !== "interests") expect(JSON.stringify(lane.where)).toContain('"status":"ACTIVE"');
    }
  });

  it("caps focused lanes and shares them across categories rather than spending the entire budget on many goals", () => {
    const labels = (prefix: string) => Array.from({ length: 30 }, (_, index) => `${prefix} ${index}`);
    const member = viewer({ goals: labels("goal"), needs: labels("need"), skills: labels("skill"), interests: labels("interest") });
    const lanes = matchingRetrievalLanes(member, 10);
    expect(lanes.filter(({ focused }) => !focused)).toHaveLength(4);
    const focused = lanes.filter(({ focused }) => focused);
    expect(focused).toHaveLength(8);
    expect(focused.map(({ key }) => key.split(":")[0])).toEqual(["goals", "needs", "abilities", "interests", "goals", "needs", "abilities", "interests"]);
    expect(matchingRetrievalLanes(member, 10)).toEqual(lanes);
    expect(matchingRetrievalLanes(member, 11).filter(({ focused }) => focused).map(({ key }) => key)).not.toEqual(focused.map(({ key }) => key));
  });

  it("deduplicates equivalent focused requirements and ignores explicitly negated or empty evidence", () => {
    const lanes = matchingRetrievalLanes(viewer({ needs: ["K8s", "Kubernetes", "I cannot offer React", "", "Python"] }), 10);
    expect(lanes.filter(({ focused }) => focused)).toHaveLength(2);
    expect(JSON.stringify(lanes)).not.toContain("React");
    expect(matchingRetrievalLanes(viewer({ needs: ["I cannot offer React", ""] }), 10)).toEqual([]);
  });

  it("retains all authorization predicates in broad, focused, exploration, count and wrapped queries", async () => {
    db.count.mockResolvedValue(501);
    await retrieveMatchingCandidates(viewer({ needs: ["Kubernetes", "Product design"], interests: ["AI"] }), base, now);
    const queries = [...db.count.mock.calls, ...db.findMany.mock.calls].map(([query]) => query as { where: Prisma.UserWhereInput });
    for (const { where } of queries) {
      expect(where === base || (Array.isArray(where.AND) && where.AND[0] === base)).toBe(true);
    }
    for (const [query] of db.findMany.mock.calls) expect(query.include).toBe(matchingGraphInclude);
    expect(db.findMany.mock.calls.some(([query]) => query.take === 20)).toBe(true);
    expect(db.findMany.mock.calls.every(([query]) => query.take <= 100)).toBe(true);
  });

  it("rotates within relevant lanes and does not permanently select only recently updated profiles", async () => {
    db.count.mockResolvedValue(501);
    const records = Array.from({ length: 501 }, (_, index) => ({ id: `candidate-${index}` }));
    db.findMany.mockImplementation(async ({ skip = 0, take }: { skip?: number; take: number }) => records.slice(skip, skip + take));
    const member = viewer({ goals: ["Launch a business"] });
    await retrieveMatchingCandidates(member, base, now);
    const firstQueries = db.findMany.mock.calls.map(([query]) => query);
    const focusedDay = firstQueries.find(({ where }) => where !== base)!;
    expect(focusedDay).toMatchObject({ orderBy: { id: "asc" }, take: 100 });
    db.findMany.mockClear();
    await retrieveMatchingCandidates(member, base, new Date("2026-10-04T12:00:00Z"));
    const nextDay = db.findMany.mock.calls.map(([query]) => query).find(({ where }) => where !== base)!;
    expect(nextDay.skip).toBe((focusedDay.skip + 37) % 501);
  });

  it("wraps a relevant lane at most once, includes its old tail, and deduplicates overlapping lanes", async () => {
    db.count.mockImplementation(async ({ where }: { where: Prisma.UserWhereInput }) => where === base ? 0 : 101);
    const records = Array.from({ length: 101 }, (_, index) => ({ id: `candidate-${index}` }));
    db.findMany.mockImplementation(async ({ skip = 0, take }: { skip?: number; take: number }) => records.slice(skip, skip + take));
    const output = await retrieveMatchingCandidates(viewer({ goals: ["Kubernetes"], interests: ["Kubernetes"] }), base, now);
    expect(db.findMany.mock.calls.some(([query]) => query.skip === undefined)).toBe(true);
    expect(output.some(({ id }) => id === "candidate-100")).toBe(true);
    expect(new Set(output.map(({ id }) => id)).size).toBe(output.length);
    expect(db.findMany.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("does not issue empty lane queries and bounds cold-start exploration without inventing results", async () => {
    const output = await retrieveMatchingCandidates(viewer(), base, now);
    expect(output).toEqual([]);
    expect(db.count).toHaveBeenCalledExactlyOnceWith({ where: base });
    expect(db.findMany).not.toHaveBeenCalled();
    db.count.mockResolvedValue(3);
    await retrieveMatchingCandidates(viewer(), base, now);
    expect(db.findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: base, skip: 0, take: 3 }));
  });
});
