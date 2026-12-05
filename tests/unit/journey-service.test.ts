import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http/errors";
import { journeyCreateSchema, journeyDirectorySchema, journeyHistorySchema, journeyPostSchema, journeyUpdateSchema } from "@/lib/validation/social";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), evaluate: vi.fn(),
  db: {
    $queryRaw: vi.fn(), user: { findFirst: vi.fn() }, contentRestriction: { findFirst: vi.fn(), findMany: vi.fn() },
    journey: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    journeyPost: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    journeyFollower: { upsert: vi.fn(), deleteMany: vi.fn() }, auditLog: { create: vi.fn() },
  },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.db, $transaction: mocks.transaction } }));
vi.mock("@/server/services/moderation-policy", () => ({ evaluateContent: mocks.evaluate }));
vi.mock("@/server/services/moderated-mutation-service", () => ({ executeModeratedMutation: async (input: { evaluate: () => Promise<unknown>; authorize: (db: typeof mocks.db) => Promise<void>; publish: (db: typeof mocks.db) => Promise<unknown> }) => {
  await input.evaluate(); await input.authorize(mocks.db); return input.publish(mocks.db);
} }));

import { addJourneyPost, createJourney, deleteJourneyPost, followJourney, getJourney, listJourneyPage, listJourneyPosts, unfollowJourney, updateJourney, updateJourneyPost } from "@/server/services/journey-service";

const now = new Date("2026-10-02T00:00:00.000Z");
const createdAt = new Date("2026-10-01T00:00:00.000Z");
const post = (id = "post") => ({ id, journeyId: "journey", authorId: "owner", body: "Never return this raw draft", sanitizedBody: "A useful progress note.", progress: 25, createdAt, updatedAt: createdAt });
const fixture = (id = "journey") => ({ id, userId: "owner", type: "PROJECT", title: "Build useful things", description: "I am building a useful collaborative product.", visibility: "PRIVATE", status: "ACTIVE", completedAt: null as Date | null, createdAt, updatedAt: createdAt,
  posts: [post()], followers: [], _count: { followers: 0, posts: 1 }, user: { id: "owner", profile: { firstName: "Private", lastName: "Name", headline: "Private headline", avatarUrl: "/private" }, preference: { defaultProfileVisibility: "PRIVATE" }, profilePrivacy: [], connectionsAsA: [] as { id: string }[], connectionsAsB: [] as { id: string }[] },
});
let state = fixture();

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now); vi.resetAllMocks(); state = fixture();
  mocks.transaction.mockImplementation((work: (db: typeof mocks.db) => Promise<unknown>) => work(mocks.db));
  mocks.evaluate.mockResolvedValue({ decision: "ALLOW" });
  mocks.db.user.findFirst.mockResolvedValue({ id: "viewer" });
  mocks.db.contentRestriction.findFirst.mockResolvedValue(null); mocks.db.contentRestriction.findMany.mockResolvedValue([]);
  mocks.db.journey.findFirst.mockImplementation(async () => ({ ...state }));
  mocks.db.journey.findMany.mockResolvedValue([]);
  mocks.db.journey.create.mockImplementation(async ({ data }: { data: object }) => { Object.assign(state, data); return { ...state }; });
  mocks.db.journey.update.mockImplementation(async ({ data }: { data: object }) => { Object.assign(state, data); return { ...state }; });
  mocks.db.journeyPost.findFirst.mockResolvedValue(post()); mocks.db.journeyPost.findMany.mockResolvedValue([]);
  mocks.db.journeyPost.create.mockImplementation(async ({ data }: { data: object }) => ({ ...post(), ...data }));
  mocks.db.journeyPost.update.mockImplementation(async ({ data }: { data: object }) => ({ ...post(), ...data }));
});
afterEach(() => vi.useRealTimers());

describe("Journey strict schemas", () => {
  it("preserves visibility on partial metadata updates and rejects unsanitized empty input", () => {
    expect(journeyUpdateSchema.parse({ title: "Refined objective" })).toEqual({ title: "Refined objective" });
    expect(journeyUpdateSchema.parse({ completed: false })).toEqual({ completed: false });
    expect(journeyUpdateSchema.safeParse({}).success).toBe(false);
    expect(journeyUpdateSchema.safeParse({ userId: "attacker" }).success).toBe(false);
    expect(journeyCreateSchema.safeParse({ type: "PROJECT", title: "<br>", description: "<strong> </strong>" }).success).toBe(false);
    expect(journeyPostSchema.safeParse({ body: "<br>" }).success).toBe(false);
    expect(journeyPostSchema.parse({ body: "Update", progress: null })).toEqual({ body: "Update", progress: null });
    expect(journeyPostSchema.safeParse({ body: "Update", progress: 101 }).success).toBe(false);
  });
  it("uses bounded directory/history defaults and rejects unknown filters", () => {
    expect(journeyDirectorySchema.parse({})).toEqual({ view: "explore", status: "all", limit: 12 });
    expect(journeyHistorySchema.parse({})).toEqual({ limit: 20 });
    for (const input of [{ q: "x".repeat(201) }, { view: "private" }, { status: "ARCHIVED" }, { type: "FAKE" }, { limit: 51 }, { unknown: true }]) expect(journeyDirectorySchema.safeParse(input).success).toBe(false);
  });
});

describe("Journey read boundaries and keyset history", () => {
  it("applies owner, accepted-connection and moderation predicates before page limits", async () => {
    mocks.db.contentRestriction.findMany.mockResolvedValue([{ subjectType: "JOURNEY", subjectId: "hidden-journey" }, { subjectType: "JOURNEY_POST", subjectId: "hidden-post" }, { subjectType: "USER", subjectId: "hidden-owner" }]);
    await listJourneyPage("viewer", { view: "following", status: "completed", type: "PROJECT", q: "product" });
    const query = mocks.db.journey.findMany.mock.calls[0]![0];
    expect(query.take).toBe(13);
    expect(query.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(query.where).toMatchObject({ type: "PROJECT", followers: { some: { userId: "viewer" } }, OR: [{ status: "COMPLETED" }, { completedAt: { not: null } }] });
    expect(query.where.AND[0]).toMatchObject({ id: { notIn: ["hidden-journey"] }, user: { id: { notIn: ["hidden-owner"] }, initiatedBlocks: { none: { blockedId: "viewer" } } } });
    expect(JSON.stringify(query.where.AND[0].OR)).toContain('"CONNECTIONS_ONLY"');
    expect(JSON.stringify(query.where.AND[0].OR)).toContain('"status":"ACTIVE"');
    expect(query.include.posts.where.id).toEqual({ notIn: ["hidden-post"] });
    expect(query.include._count.select.posts.where.id).toEqual({ notIn: ["hidden-post"] });
  });
  it("returns only sanitized post bodies and authorized identity fields", async () => {
    const hidden = await getJourney("viewer", "journey");
    expect(hidden.isOwner).toBe(false);
    expect(hidden.user.profile).toEqual({ firstName: null, lastName: null, headline: null, avatarUrl: null });
    expect(hidden.posts[0]).not.toHaveProperty("body");
    expect(hidden.user).not.toHaveProperty("connectionsAsA");
    state.user.preference.defaultProfileVisibility = "CONNECTIONS_ONLY";
    state.user.connectionsAsA = [{ id: "accepted" }];
    expect((await getJourney("viewer", "journey")).user.profile.firstName).toBe("Private");
  });
  it("uses immutable createdAt/id boundaries and rejects cross-filter/viewer cursor reuse", async () => {
    mocks.db.journey.findMany.mockResolvedValueOnce([fixture("c"), fixture("b"), fixture("a")]);
    const first = await listJourneyPage("viewer", { limit: 2 });
    expect(first.journeys.map(({ id }) => id)).toEqual(["c", "b"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    mocks.db.journey.findMany.mockResolvedValueOnce([fixture("a")]);
    const second = await listJourneyPage("viewer", { limit: 2, cursor: first.nextCursor! });
    expect(second.nextCursor).toBeNull();
    expect(mocks.db.journey.findMany.mock.calls[1]![0].where.AND[1]).toEqual({ createdAt: { lte: now }, OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: "b" } }] });
    for (const input of [{ cursor: `${first.nextCursor}x` }, { cursor: first.nextCursor!, view: "mine" as const }, { cursor: first.nextCursor!, status: "active" as const }, { cursor: first.nextCursor!, q: "changed" }]) await expect(listJourneyPage("viewer", input)).rejects.toMatchObject({ status: 400 });
    await expect(listJourneyPage("other", { cursor: first.nextCursor! })).rejects.toMatchObject({ status: 400 });
  });
  it("paginates detail's latest20 into the same authorized history and scopes cursors to the Journey", async () => {
    state.posts = Array.from({ length: 21 }, (_, index) => post(`post-${String(30 - index).padStart(2, "0")}`));
    const detail = await getJourney("viewer", "journey");
    expect(detail.posts).toHaveLength(20); expect(detail.postsNextCursor).toEqual(expect.any(String));
    mocks.db.journeyPost.findMany.mockResolvedValue([state.posts[20]]);
    expect((await listJourneyPosts("viewer", "journey", { cursor: detail.postsNextCursor! })).posts).toHaveLength(1);
    expect(mocks.db.journeyPost.findMany.mock.calls[0]![0].where).toHaveProperty("journey.OR");
    await expect(listJourneyPosts("viewer", "other", { cursor: detail.postsNextCursor! })).rejects.toMatchObject({ status: 400 });
  });
});

describe("Journey owner lifecycle", () => {
  it("creates moderated, sanitized Journeys with real IDs and audit records", async () => {
    const result = await createJourney("owner", { type: "PROJECT", title: "<b>Build a tool</b>", description: "A helpful collaboration tool for people.", visibility: "PRIVATE" });
    expect(result.id).not.toBe("journey");
    expect(result.title).toBe("Build a tool");
    expect(mocks.evaluate).toHaveBeenCalledWith(expect.objectContaining({ surface: "JOURNEY", sourceId: result.id }));
    expect(mocks.db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ entityId: result.id, action: "JOURNEY_CREATED" }) }));
  });
  it("completes and reopens without manufacturing percentage progress", async () => {
    expect(await updateJourney("owner", "journey", { completed: true })).toMatchObject({ status: "COMPLETED", completedAt: now });
    expect(mocks.db.journeyPost.create).not.toHaveBeenCalled();
    await expect(addJourneyPost("owner", "journey", "A new note", 100)).rejects.toMatchObject({ status: 409 });
    expect(await updateJourney("owner", "journey", { completed: false })).toMatchObject({ status: "ACTIVE", completedAt: null });
  });
  it("rejects non-owner writes before moderation and leaves privacy unchanged on title-only edits", async () => {
    await expect(updateJourney("viewer", "journey", { title: "Hijacked title" })).rejects.toMatchObject({ status: 403 });
    await expect(addJourneyPost("viewer", "journey", "Unauthorized note")).rejects.toMatchObject({ status: 403 });
    expect(mocks.evaluate).not.toHaveBeenCalled();
    await updateJourney("owner", "journey", { title: "Updated purpose" });
    expect(mocks.db.journey.update.mock.calls[0]![0].data).not.toHaveProperty("visibility");
    expect(state.visibility).toBe("PRIVATE");
  });
  it("rechecks completion and modification conflicts after provider latency", async () => {
    mocks.evaluate.mockImplementationOnce(async () => { state.status = "COMPLETED"; state.completedAt = now; });
    await expect(addJourneyPost("owner", "journey", "A note arriving late")).rejects.toMatchObject({ status: 409 });
    expect(mocks.db.journeyPost.create).not.toHaveBeenCalled();
    state.status = "ACTIVE"; state.completedAt = null;
    mocks.evaluate.mockImplementationOnce(async () => { state.updatedAt = now; });
    await expect(updateJourney("owner", "journey", { title: "A stale title edit" })).rejects.toMatchObject({ status: 409 });
    expect(mocks.db.journey.update).not.toHaveBeenCalled();
  });
  it("keeps previous content intact when moderation holds an edit", async () => {
    mocks.evaluate.mockRejectedValue(new ApiError(422, "CONTENT_HELD", "Held"));
    await expect(updateJourneyPost("owner", "journey", "post", { body: "Held edit" })).rejects.toMatchObject({ code: "CONTENT_HELD" });
    expect(mocks.db.journeyPost.update).not.toHaveBeenCalled();
  });
  it("edits old progress while completed, preserves omitted percentages and supports explicit clearing", async () => {
    state.status = "COMPLETED"; state.completedAt = now;
    await updateJourneyPost("owner", "journey", "post", { body: "Corrected note" });
    expect(mocks.db.journeyPost.update.mock.calls[0]![0].data).not.toHaveProperty("progress");
    expect(await updateJourneyPost("owner", "journey", "post", { body: "A qualitative note", progress: null })).toMatchObject({ id: "post", journeyId: "journey", progress: null });
  });
  it("deletes only an authorized post belonging to the supplied Journey", async () => {
    expect(await deleteJourneyPost("owner", "journey", "post")).toEqual({ deleted: true, id: "post" });
    expect(mocks.db.journeyPost.findFirst.mock.calls[0]![0].where).toMatchObject({ journeyId: "journey", authorId: "owner", AND: expect.arrayContaining([{ id: "post" }]) });
    mocks.db.journeyPost.findFirst.mockResolvedValue(null);
    await expect(deleteJourneyPost("owner", "journey", "foreign-post")).rejects.toMatchObject({ status: 404 });
    expect(mocks.db.journeyPost.delete).toHaveBeenCalledOnce();
  });
  it("supports completed/connection-visible follows and privacy-independent unfollow", async () => {
    state.status = "COMPLETED"; state.completedAt = now; state.visibility = "CONNECTIONS_ONLY";
    mocks.db.journeyFollower.upsert.mockResolvedValue({ journeyId: "journey", userId: "viewer", createdAt: now });
    expect(await followJourney("viewer", "journey")).toMatchObject({ journeyId: "journey", userId: "viewer" });
    await expect(followJourney("owner", "journey")).rejects.toMatchObject({ status: 400 });
    mocks.db.journey.findFirst.mockResolvedValue(null);
    expect(await unfollowJourney("viewer", "journey")).toEqual({ following: false });
    expect(mocks.db.journeyFollower.deleteMany).toHaveBeenCalledWith({ where: { journeyId: "journey", userId: "viewer" } });
  });
});
