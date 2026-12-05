import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ search: vi.fn(), matches: vi.fn(), reproject: vi.fn() }));
vi.mock("@/server/services/search-service", () => ({ globalSearch: mocks.search, reprojectSearchSources: mocks.reproject }));
vi.mock("@/server/services/matching-service", () => ({ showMatches: mocks.matches }));
import { retrieveAgentSources, revalidateAgentSources } from "@/server/services/agent-retrieval";

const empty = () => ({ people: [], opportunities: [], circles: [], events: [], projects: [] });
const records = () => ({
  people: [{ id: "person", name: "Alex", headline: "Distributed systems engineer", skills: ["Kubernetes", "Python"], privateNeeds: ["Private hiring plans"], email: "private@example.test" }],
  opportunities: [{ id: "opportunity", title: "Kubernetes collaboration", type: "COLLABORATION", remote: true, deadline: new Date("2027-01-01T00:00:00Z"), secretBudget: "Do not disclose" }],
  circles: [{ id: "circle", name: "Kubernetes builders", description: "Learn practical operations together", category: "Engineering", memberCount: 18, privateNotes: "Hidden note" }],
  events: [{ id: "event", title: "Kubernetes workshop", startsAt: new Date("2027-02-01T00:00:00Z"), mode: "ONLINE", meetingUrl: "https://private.invalid" }],
  projects: [{ id: "project", title: "Outside the Agent contract" }],
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.search.mockResolvedValue(records());
  mocks.reproject.mockResolvedValue(records());
  mocks.matches.mockResolvedValue({ matches: [] });
});

describe("Agent public retrieval", () => {
  it("uses word-aware public search for multiword expertise instead of a full-sentence lookup", async () => {
    const result = await retrieveAgentSources("viewer", "Find someone who understands distributed systems", "people");
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith("viewer", "distributed systems", 6, { type: "people", offset: 0 });
    expect(result.term).toBe("distributed systems");
    expect(result.sources).toEqual([{ type: "user", id: "person", label: "Alex — Distributed systems engineer", evidence: ["Public skill: Kubernetes", "Public skill: Python"] }]);
    expect(mocks.matches).not.toHaveBeenCalled();
  });

  it.each([['Find someone who knows "C++"', "C++"], ['Find people working on “distributed systems”', "distributed systems"]])("preserves quoted phrase semantics: %s", async (query, term) => {
    await retrieveAgentSources("viewer", query, "people");
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith("viewer", term, 6, { type: "people", offset: 0, exactPhrase: true });
  });

  it.each([
    ["Find an expert in distributed systems", "distributed systems"],
    ["Find Kubernetes experts and explain why they fit", "Kubernetes"],
    ["Find a mentor with product design experience; provide a detailed explanation of each match", "product design"],
    ["Find an expert in Python with detailed explanations", "Python"],
    ["Find a mentor", "mentor"],
  ])("separates topic retrieval from specialist and response-style wrappers: %s", async (query, term) => {
    await retrieveAgentSources("viewer", query, "people");
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith("viewer", term, 6, { type: "people", offset: 0 });
    expect(mocks.matches).not.toHaveBeenCalled();
  });

  it("does not treat a quoted word in answer-format instructions as the search phrase or scope", async () => {
    await retrieveAgentSources("viewer", 'Find an expert in Kubernetes and include a detailed explanation of "circles"', "all");
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith("viewer", "Kubernetes", 6, { type: "people", offset: 0 });
  });

  it.each([
    ["Find a product designer", "people", "user", "product design"],
    ["Find Kubernetes jobs", "opportunities", "opportunity", "Kubernetes"],
    ["Find Kubernetes communities", "circles", "circle", "Kubernetes"],
    ["Find upcoming Kubernetes events", "events", "event", "Kubernetes"],
  ])("infers a clearly requested group without leaking unrelated groups: %s", async (query, type, resultType, term) => {
    const result = await retrieveAgentSources("viewer", query, "all");
    expect(mocks.search).toHaveBeenCalledWith("viewer", term, 6, { type, offset: 0 });
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]?.type).toBe(resultType);
  });

  it("honors an explicit scope over words naming a different category", async () => {
    const result = await retrieveAgentSources("viewer", "Find a Kubernetes engineer", "events");
    expect(mocks.search).toHaveBeenCalledWith("viewer", "Kubernetes engineer", 6, { type: "events", offset: 0 });
    expect(result.sources.map(({ type }) => type)).toEqual(["event"]);
    expect(mocks.matches).not.toHaveBeenCalled();
  });

  it("preserves mixed results for a broad topic and forwards only whitelisted evidence", async () => {
    const result = await retrieveAgentSources("viewer", "Kubernetes", "all");
    expect(mocks.search).toHaveBeenCalledWith("viewer", "Kubernetes", 6, { type: "all", offset: 0 });
    expect(result.sources.map(({ type }) => type)).toEqual(["user", "opportunity", "circle", "event"]);
    expect(result.sources[1]?.evidence).toEqual(["Type: collaboration", "Remote: yes", "Listed deadline: 2027-01-01T00:00:00.000Z"]);
    expect(result.sources[2]?.evidence).toEqual(["Description: Learn practical operations together", "Category: Engineering", "Members: 18"]);
    expect(result.sources[3]?.evidence).toEqual(["Starts at: 2027-02-01T00:00:00.000Z", "Format: online"]);
    expect(JSON.stringify(result)).not.toMatch(/Private hiring|private@example|secretBudget|Do not disclose|Hidden note|private\.invalid|Outside the Agent/);
  });

  it("uses metered discovery only for a general new-people recommendation", async () => {
    mocks.matches.mockResolvedValue({ matches: [{ candidate: { id: "match", name: "Jamie", headline: "Builder", skills: ["React"], privateGoals: ["Hidden"] }, explanation: "Private matching reason" }] });
    const result = await retrieveAgentSources("viewer", "Who should I meet this week?", "all");
    expect(mocks.matches).toHaveBeenCalledExactlyOnceWith("viewer", 6);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(result.sources).toEqual([{ type: "user", id: "match", label: "Jamie — Builder", evidence: ["Public skill: React"] }]);
    expect(JSON.stringify(result)).not.toMatch(/Hidden|Private matching/);
  });

  it.each(["Find a Kubernetes expert", "Who should I reconnect with?", "Find a mentor"])("does not pad a specific or unsupported request with discovery results: %s", async (query) => {
    mocks.search.mockResolvedValue(empty());
    expect((await retrieveAgentSources("viewer", query, "all")).sources).toEqual([]);
    expect(mocks.matches).not.toHaveBeenCalled();
  });

  it("balances broad results before applying the twelve-source bound", async () => {
    const input = records();
    mocks.search.mockResolvedValue(Object.fromEntries(Object.entries(input).map(([key, rows]) => [key, Array.from({ length: 6 }, (_, index) => ({ ...rows[0], id: `${key}${index}` }))])));
    const result = await retrieveAgentSources("viewer", "Kubernetes", "all");
    expect(result.sources).toHaveLength(12);
    for (const type of ["user", "opportunity", "circle", "event"]) expect(result.sources.filter((item) => item.type === type)).toHaveLength(3);
  });

  it("deduplicates IDs, sanitizes and bounds public evidence, and does not retain empty labels", async () => {
    const person = { id: "same", name: "<b>Alex</b>", headline: "x".repeat(600), skills: ["<em>React</em>", "React", "", ...Array.from({ length: 12 }, (_, index) => `Skill${index}`)] };
    mocks.search.mockResolvedValue({ ...empty(), people: [person, person] });
    const result = await retrieveAgentSources("viewer", "React", "people");
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]?.label.length).toBeLessThanOrEqual(300);
    expect(result.sources[0]?.evidence).toHaveLength(6);
    expect(result.sources[0]?.evidence?.[0]).toBe("Public skill: React");
    expect(JSON.stringify(result)).not.toMatch(/<b>|<em>/);
  });

  it("bounds extracted search terms to the scoped search limit", async () => {
    await retrieveAgentSources("viewer", `Find people with ${"k".repeat(300)}`, "people");
    expect(mocks.search.mock.calls[0]?.[1]).toHaveLength(160);
  });

  it("does not manufacture records when retrieval fails", async () => {
    mocks.search.mockRejectedValue(new Error("Search failed"));
    await expect(retrieveAgentSources("viewer", "Kubernetes", "people")).rejects.toThrow("Search failed");
    expect(mocks.matches).not.toHaveBeenCalled();
  });

  it("revalidates only original scoped IDs, drops denied records and replaces stale public evidence", async () => {
    const original = [{ type: "user", id: "person", label: "Old name — formerly public headline", evidence: ["Private now"] }, { type: "user", id: "removed", label: "Removed" }, { type: "circle", id: "circle", label: "Circle" }];
    const result = await revalidateAgentSources("viewer", original, "people");
    expect(mocks.reproject).toHaveBeenCalledExactlyOnceWith("viewer", [{ type: "user", id: "person" }, { type: "user", id: "removed" }]);
    expect(result).toEqual([{ type: "user", id: "person", label: "Alex — Distributed systems engineer", evidence: ["Public skill: Kubernetes", "Public skill: Python"] }]);
    expect(JSON.stringify(result)).not.toMatch(/Old name|formerly public|Private now|Removed/);
    expect(mocks.search).not.toHaveBeenCalled(); expect(mocks.matches).not.toHaveBeenCalled();
  });

  it("bounds and deduplicates revalidation without expanding a zero-result response", async () => {
    expect(await revalidateAgentSources("viewer", [], "all")).toEqual([]);
    expect(mocks.reproject).not.toHaveBeenCalled();
    await revalidateAgentSources("viewer", Array.from({ length: 40 }, (_, index) => ({ type: "user", id: `member${Math.floor(index / 2)}`, label: "Member" })), "all");
    expect(mocks.reproject.mock.calls[0]![1]).toHaveLength(12);
    expect(mocks.matches).not.toHaveBeenCalled();
  });
});
