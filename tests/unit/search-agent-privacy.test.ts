import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ block: vi.fn(), user: vi.fn(), opportunity: vi.fn(), circle: vi.fn(), event: vi.fn(), project: vi.fn(), excluded: vi.fn(), restrictions: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { block: { findMany: mocks.block }, user: { findMany: mocks.user }, opportunity: { findMany: mocks.opportunity }, circle: { findMany: mocks.circle }, event: { findMany: mocks.event }, project: { findMany: mocks.project } } }));
vi.mock("@/server/services/moderation-projection-service", () => ({ moderationExcludedUserIds: mocks.excluded, activeRestrictionSet: mocks.restrictions }));
import { globalSearch, reprojectSearchSources } from "@/server/services/search-service";
const restrictionIds: Record<string, string[]> = { CIRCLE: ["removed-circle"], OPPORTUNITY: ["removed-opportunity"], EVENT: ["removed-event"], STORAGE_OBJECT: ["removed-avatar"] };
const person = (id = "person") => ({ id, profile: { firstName: "Private", lastName: "Identity", headline: "Private expertise", avatarUrl: "/private-avatar", avatarStorageObjectId: null }, preference: { defaultProfileVisibility: "PRIVATE" }, profilePrivacy: [], skills: [{ skill: { name: "React" } }], interests: [], goals: [] });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.block.mockResolvedValue([{ blockerId: "viewer", blockedId: "blocked" }]); mocks.excluded.mockResolvedValue(new Set(["removed-owner"]));
  mocks.restrictions.mockResolvedValue({ ids: (type: string) => new Set(restrictionIds[type] ?? []), has: (type: string, id: string) => restrictionIds[type]?.includes(id) ?? false });
  for (const fn of [mocks.user, mocks.opportunity, mocks.circle, mocks.event, mocks.project]) fn.mockResolvedValue([]);
});

describe("Shared search privacy for Agent grounding", () => {
  it("excludes moderated creators before opportunity, Circle and event query limits", async () => {
    await globalSearch("viewer", "React", 6);
    for (const [fn, field] of [[mocks.opportunity, "creator"], [mocks.circle, "creator"], [mocks.event, "organizer"]] as const) {
      const where = fn.mock.calls[0]![0].where;
      expect(where[field]).toMatchObject({ id: { notIn: ["removed-owner"] }, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true, initiatedBlocks: { none: { blockedId: "viewer" } }, receivedBlocks: { none: { blockerId: "viewer" } } });
      expect(fn.mock.calls[0]![0].take).toBe(6);
    }
    expect(mocks.user.mock.calls[0]![0].where.id.notIn).toEqual(["viewer", "blocked", "removed-owner"]);
    expect(mocks.opportunity.mock.calls[0]![0].where).toMatchObject({ visibility: "PUBLIC", status: "OPEN" });
  });
  it("requires a safe event parent Circle and current membership for nonpublic events", async () => {
    await globalSearch("viewer", "React");
    const where = mocks.event.mock.calls[0]![0].where;
    expect(where.cancelledAt).toBeNull(); expect(where.startsAt.gte).toBeInstanceOf(Date);
    expect(where.AND[1]).toMatchObject({ OR: [{ circleId: null }, { circle: { id: { notIn: ["removed-circle"] }, creator: { id: { notIn: ["removed-owner"] } }, OR: [{ visibility: "PUBLIC" }, { members: { some: { userId: "viewer", status: "ACTIVE" } } }] } }] });
  });
  it("projects only public person fields even when a matching public skill is returned", async () => {
    mocks.user.mockResolvedValue([person()]);
    const result = await globalSearch("viewer", "React");
    expect(result.people).toEqual([{ id: "person", name: "Kinlume member", headline: null, avatarUrl: null, skills: ["React"] }]);
    expect(JSON.stringify(result)).not.toMatch(/Private|private-avatar|profilePrivacy/);
  });
  it("does not disclose a private-name match and hides a moderated avatar", async () => {
    mocks.user.mockResolvedValue([person()]);
    expect((await globalSearch("viewer", "Private")).people).toEqual([]);
    mocks.user.mockResolvedValue([{ ...person(), preference: { defaultProfileVisibility: "PUBLIC" }, profile: { ...person().profile, avatarStorageObjectId: "removed-avatar" } }]);
    expect((await globalSearch("viewer", "React")).people[0]).toMatchObject({ name: "Private Identity", avatarUrl: null });
  });
  it("bounds retrieval limits and short-circuits insufficient search input", async () => {
    expect(await globalSearch("viewer", "R", 5000)).toEqual({ people: [], opportunities: [], circles: [], events: [], projects: [] });
    expect(mocks.user).not.toHaveBeenCalled();
    await globalSearch("viewer", "React", 5000);
    expect(mocks.event.mock.calls[0]![0].take).toBe(50); expect(mocks.user.mock.calls[0]![0].take).toBe(200);
    await globalSearch("viewer", "React", Number.NaN);
    expect(mocks.event.mock.calls[1]![0].take).toBe(8);
  });
  it("bounds oversized queries before hitting storage", async () => {
    expect((await globalSearch("viewer", "x".repeat(161), 12, { type: "people", offset: 0 })).people).toEqual([]);
    expect(mocks.user).not.toHaveBeenCalled(); expect(mocks.block).not.toHaveBeenCalled();
  });
  it("retains the Agent's existing 200-character search contract", async () => {
    await globalSearch("viewer", "a".repeat(200));
    expect(mocks.block).toHaveBeenCalledOnce(); expect(mocks.user).toHaveBeenCalledOnce();
  });
  it("matches scoped event words across public fields without relaxing parent access", async () => {
    await globalSearch("viewer", "Python Bengaluru", 8, { type: "events", offset: 0 });
    const where = mocks.event.mock.calls[0]![0].where;
    expect(where.AND[0].AND).toHaveLength(2);
    expect(where.AND[0].AND[1].OR[1]).toEqual({ description: { contains: "Bengaluru", mode: "insensitive" } });
    expect(where.AND[1].OR[1].circle.members).toBeUndefined();
    expect(where.AND[1].OR[1].circle.OR[1]).toEqual({ members: { some: { userId: "viewer", status: "ACTIVE" } } });
  });
  it("scopes category reads and applies stable pagination before projection", async () => {
    await globalSearch("viewer", "Product design", 13, { type: "projects", offset: 12 });
    expect(mocks.user).not.toHaveBeenCalled(); expect(mocks.opportunity).not.toHaveBeenCalled();
    expect(mocks.circle).not.toHaveBeenCalled(); expect(mocks.event).not.toHaveBeenCalled();
    expect(mocks.project).toHaveBeenCalledWith(expect.objectContaining({ skip: 12, take: 13, orderBy: { id: "asc" }, where: expect.objectContaining({ AND: expect.arrayContaining([
      { OR: [{ title: { contains: "Product", mode: "insensitive" } }, { description: { contains: "Product", mode: "insensitive" } }] },
      { OR: [{ title: { contains: "design", mode: "insensitive" } }, { description: { contains: "design", mode: "insensitive" } }] },
    ]) }) }));
  });
  it("checks field privacy in the database before paginating person matches", async () => {
    await globalSearch("viewer", "Ada Lovelace", 13, { type: "people", offset: 12 });
    const args = mocks.user.mock.calls[0]![0];
    expect(args).toMatchObject({ take: 13, skip: 12, orderBy: { id: "asc" } });
    expect(args.where.AND).toHaveLength(2);
    expect(args.where.AND[0].OR[0].AND[0]).toMatchObject({ OR: [
      { profilePrivacy: { some: { field: "name", visibility: "PUBLIC" } } },
      { profilePrivacy: { none: { field: "name" } } },
    ] });
    expect(args.where.AND[1].OR[1].AND[0].OR[0].profilePrivacy.some).toEqual({ field: "headline", visibility: "PUBLIC" });
  });

  it("reprojects only original IDs with current safety and field privacy instead of running a new search", async () => {
    mocks.user.mockResolvedValue([person()]);
    const result = await reprojectSearchSources("viewer", [{ type: "user", id: "person" }, { type: "event", id: "event" }]);
    expect(result.people).toEqual([{ id: "person", name: "Kinlume member", headline: null, avatarUrl: null, skills: ["React"] }]);
    expect(mocks.user.mock.calls[0]![0]).toMatchObject({ take: 12, where: { id: { in: ["person"], notIn: ["viewer", "blocked", "removed-owner"] }, AND: [], preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } } } });
    expect(mocks.event.mock.calls[0]![0].where).toMatchObject({ id: { in: ["event"], notIn: ["removed-event"] }, cancelledAt: null, organizer: { id: { notIn: ["removed-owner"] } } });
    expect(mocks.event.mock.calls[0]![0].where.AND[1].OR[1].circle.OR[1]).toEqual({ members: { some: { userId: "viewer", status: "ACTIVE" } } });
    expect(mocks.opportunity).not.toHaveBeenCalled(); expect(mocks.circle).not.toHaveBeenCalled(); expect(mocks.project).not.toHaveBeenCalled();
  });

  it("short-circuits empty or invalid references and strictly caps unique re-projection IDs", async () => {
    await reprojectSearchSources("viewer", [{ type: "__proto__", id: "person" }, { type: "user", id: "invalid/id" }]);
    expect(mocks.user).not.toHaveBeenCalled(); expect(mocks.block).not.toHaveBeenCalled();
    await reprojectSearchSources("viewer", Array.from({ length: 40 }, (_, index) => ({ type: "user", id: `member${Math.floor(index / 2)}` })));
    expect(mocks.user.mock.calls[0]![0].where.id.in).toHaveLength(12);
    expect(mocks.user.mock.calls[0]![0].where.id.in).not.toContain("member12");
  });
});
