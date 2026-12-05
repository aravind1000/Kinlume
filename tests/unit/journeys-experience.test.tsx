// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), push: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
import { JourneysExperience, adaptJourneys } from "@/components/nexus/journeys-experience";
import { JourneyDialog, JourneyProgressDialog } from "@/components/nexus/journey-dialogs";
import { JourneyDetail } from "@/components/nexus/journey-detail";
import { NexusApiError } from "@/components/nexus/api-client";
import { adaptJourney, parseJourneyPage, parseJourneyProgress } from "@/components/nexus/journey-data";

function row(id: string, owner = false) {
  return { id, title: `Useful journey ${id}`, description: "A practical learning project with useful progress and honest lessons.", type: "PROJECT", status: "ACTIVE", visibility: "PUBLIC", isOwner: owner, userId: owner ? "viewer" : `author-${id}`, startedAt: "2030-09-01T10:00:00.000Z", createdAt: "2030-09-01T10:00:00.000Z", completedAt: null,
    user: { id: owner ? "viewer" : `author-${id}`, profile: { firstName: "Asha", lastName: "Rao", avatarUrl: null } },
    updatedAt: "2030-09-01T10:00:00.000Z", postsNextCursor: null, posts: [], followers: [], _count: { posts: 0, followers: 0 } };
}
const summary = (id = "one", owner = true) => adaptJourneys({ journeys: [row(id, owner)] })[0]!;
const post = (journeyId = "one", id = "post-one") => ({ id, journeyId, authorId: "viewer", sanitizedBody: "Interviewed five learners and documented the next useful experiment.", progress: 25, createdAt: "2030-09-02T10:00:00.000Z", updatedAt: "2030-09-02T10:00:00.000Z" });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; }); return { promise, resolve, reject }; }
function queryOfLastCall() { return new URL(mocks.request.mock.calls.at(-1)![0] as string, "http://localhost").searchParams; }

describe("Journey data projection", () => {
  it("keeps Home's own-profile latest preview when preview rows omit post IDs", () => {
    const projected = adaptJourney({ ...row("home", true), posts: [{ sanitizedBody: "A useful next step", progress: 0, createdAt: "2030-09-02T10:00:00.000Z" }], _count: { posts: 3, followers: 2 } });
    expect(projected).toMatchObject({ posts: 3, followers: 2, latestPost: { body: "A useful next step", progress: 0 }, updates: [] });
  });
  it("uses only privacy-projected names and sanitized progress bodies", () => {
    const projected = adaptJourney({ ...row("private"), user: { id: "owner", profile: null }, posts: [{ ...post(), body: "Never use the raw content" }], _count: { posts: -4, followers: 1.5 } });
    expect(projected).toMatchObject({ ownerName: "Kinlume member", posts: 0, followers: 0, latestPost: { body: post().sanitizedBody } });
    expect(JSON.stringify(projected)).not.toContain("Never use the raw content");
  });
  it("rejects malformed pages and unidentifiable or undated timeline updates", () => {
    expect(() => parseJourneyPage({ journeys: [row("one")], nextCursor: 3 })).toThrow();
    expect(() => parseJourneyPage({ journeys: [{ title: "No identity" }], nextCursor: null })).toThrow();
    expect(parseJourneyProgress({ ...post(), id: "" })).toBeNull();
    expect(parseJourneyProgress({ ...post(), createdAt: "not-a-date" })).toBeNull();
  });
  it("does not invent a progress estimate or infer completion from 100 percent", () => {
    expect(parseJourneyProgress({ ...post(), progress: 101 })?.progress).toBeUndefined();
    expect(parseJourneyProgress({ ...post(), progress: null })?.progress).toBeUndefined();
    expect(adaptJourney({ ...row("one"), posts: [{ ...post(), progress: 100 }] })).toMatchObject({ status: "ACTIVE", latestPost: { progress: 100 } });
  });
});

describe("compact Journeys directory", () => {
  beforeEach(() => vi.resetAllMocks()); afterEach(cleanup);

  it("renders actual compact journeys and owner actions without a second identity fetch", async () => {
    mocks.request.mockResolvedValue({ journeys: [row("one", true), row("two")], nextCursor: null });
    const { container } = render(<JourneysExperience />);
    await screen.findByRole("heading", { name: "Useful journey one" });
    expect(screen.getByRole("heading", { name: "Journeys", level: 1 })).toBeDefined();
    expect(container.querySelectorAll("article.journey-card")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Explore" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Post update" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Follow Useful journey two" })).toBeDefined();
    expect(mocks.request.mock.calls.every(([url]) => (url as string).startsWith("/api/journeys"))).toBe(true);
  });

  it("combines trimmed search, type, status and collection then clears only the filters", async () => {
    mocks.request.mockResolvedValue({ journeys: [row("one", true)], nextCursor: null }); render(<JourneysExperience />);
    await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Your journeys" }));
    fireEvent.change(screen.getByLabelText("Journey type"), { target: { value: "LEARNING" } });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "active" } });
    fireEvent.change(screen.getByLabelText("Search journeys"), { target: { value: "  Meaningful learning  " } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(Object.fromEntries(queryOfLastCall())).toMatchObject({ limit: "12", view: "mine", q: "Meaningful learning", type: "LEARNING", status: "active" }));
    await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => { expect(queryOfLastCall().get("view")).toBe("mine"); expect(queryOfLastCall().has("q")).toBe(false); expect(queryOfLastCall().has("type")).toBe(false); });
    expect((screen.getByLabelText("Search journeys") as HTMLInputElement).value).toBe("");
  });

  it("preserves current results after pagination failure and deduplicates the retry", async () => {
    mocks.request.mockResolvedValueOnce({ journeys: [row("one")], nextCursor: "page2" }).mockRejectedValueOnce(new Error("Connection interrupted")).mockResolvedValueOnce({ journeys: [row("one"), row("two")], nextCursor: null });
    render(<JourneysExperience />); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Load more journeys" }));
    await screen.findByRole("alert"); expect(screen.getByRole("heading", { name: "Useful journey one" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Load more journeys" }));
    await screen.findByRole("heading", { name: "Useful journey two" });
    expect(screen.getAllByRole("heading", { name: "Useful journey one" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load more journeys" })).toBeNull();
  });

  it("aborts an old page request when the collection changes and ignores its late result", async () => {
    const pending = deferred<unknown>();
    mocks.request.mockResolvedValueOnce({ journeys: [row("one")], nextCursor: "page2" }).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ journeys: [row("mine", true)], nextCursor: null });
    render(<JourneysExperience />); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Load more journeys" }));
    const oldSignal = (mocks.request.mock.calls.at(-1)![1] as RequestInit).signal;
    fireEvent.click(screen.getByRole("button", { name: "Your journeys" }));
    await screen.findByRole("heading", { name: "Useful journey mine" }); expect(oldSignal?.aborted).toBe(true);
    await act(async () => pending.resolve({ journeys: [row("stale")], nextCursor: null }));
    expect(screen.queryByRole("heading", { name: "Useful journey stale" })).toBeNull();
  });

  it("offers a retry for a malformed successful response instead of a false empty state", async () => {
    mocks.request.mockResolvedValueOnce({ journeys: "not-an-array" }).mockResolvedValueOnce({ journeys: [row("one")], nextCursor: null });
    render(<JourneysExperience />);
    const retry = await screen.findByRole("button", { name: "Try again" }); fireEvent.click(retry);
    await screen.findByRole("heading", { name: "Useful journey one" });
  });

  it("does not mark a journey followed from an unrelated mutation response", async () => {
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? { follower: { journeyId: "another-journey", userId: "viewer" } } : { journeys: [row("one")], nextCursor: null });
    render(<JourneysExperience />); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Follow Useful journey one" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Follow Useful journey one" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Unfollow Useful journey one" })).toBeNull();
  });

  it("removes an unfollowed journey from Following only after confirmed persistence", async () => {
    const followed = { ...row("one"), followers: [{ userId: "viewer" }], _count: { posts: 0, followers: 1 } };
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "DELETE" ? { following: false } : { journeys: [followed], nextCursor: null });
    render(<JourneysExperience />); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Following" })); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Unfollow Useful journey one" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull());
  });

  it("closes a denied directory progress editor and reloads only permitted journeys", async () => {
    mocks.request.mockResolvedValueOnce({ journeys: [row("one", true)], nextCursor: null }).mockRejectedValueOnce(new NexusApiError("Access revoked", 403, "FORBIDDEN")).mockResolvedValueOnce({ journeys: [], nextCursor: null });
    render(<JourneysExperience />); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Post update" }));
    fireEvent.change(screen.getByLabelText("Progress update"), { target: { value: "A private draft about this project." } });
    fireEvent.click(screen.getByRole("button", { name: "Publish update" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Share progress" })).toBeNull());
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull());
    await waitFor(() => expect(mocks.request.mock.calls.filter(([, init]) => !(init as RequestInit | undefined)?.method)).toHaveLength(2));
    await screen.findByText("0 journeys shown");
    expect(screen.queryByText("A private draft about this project.")).toBeNull();
  });

  it("reloads permitted directory rows when a card follow is denied", async () => {
    mocks.request.mockResolvedValueOnce({ journeys: [row("one")], nextCursor: null }).mockRejectedValueOnce(new NexusApiError("Access revoked", 404, "NOT_FOUND")).mockResolvedValueOnce({ journeys: [], nextCursor: null });
    render(<JourneysExperience />); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Follow Useful journey one" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull());
    // The old card disappears for the loading state before the refresh effect runs.
    await waitFor(() => expect(mocks.request.mock.calls.filter(([, init]) => !(init as RequestInit | undefined)?.method)).toHaveLength(2));
    await screen.findByText("0 journeys shown");
    expect(screen.queryByText("Journey added to Following.")).toBeNull();
  });

  it("aborts a pending card follow when switching collections and ignores late success", async () => {
    const pending = deferred<unknown>();
    mocks.request.mockResolvedValueOnce({ journeys: [row("one")], nextCursor: null }).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ journeys: [], nextCursor: null });
    render(<JourneysExperience />); await screen.findByRole("heading", { name: "Useful journey one" });
    fireEvent.click(screen.getByRole("button", { name: "Follow Useful journey one" }));
    const signal = (mocks.request.mock.calls.at(-1)![1] as RequestInit).signal;
    fireEvent.click(screen.getByRole("button", { name: "Your journeys" }));
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await act(async () => pending.resolve({ follower: { journeyId: "one", userId: "viewer" } }));
    expect(screen.queryByText("Journey added to Following.")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull();
  });
});

describe("Journey creation and progress dialogs", () => {
  beforeEach(() => vi.resetAllMocks()); afterEach(cleanup);
  function fillJourney() {
    fireEvent.change(screen.getByLabelText("Journey title"), { target: { value: "  A useful research project  " } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "  Building a practical tool around real learner needs.  " } });
  }
  it("creates a validated trimmed journey with explicit visibility and focus", async () => {
    mocks.request.mockResolvedValue({ journey: { id: "created", title: "A useful research project" } }); const saved = vi.fn();
    render(<JourneyDialog onClose={vi.fn()} onSaved={saved} />);
    expect(document.activeElement).toBe(screen.getByLabelText("Journey title")); fillJourney();
    fireEvent.change(screen.getByLabelText("Visibility"), { target: { value: "PRIVATE" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Journey" }));
    await waitFor(() => expect(saved).toHaveBeenCalledWith("created"));
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body)).toEqual({ title: "A useful research project", description: "Building a practical tool around real learner needs.", type: "PROJECT", visibility: "PRIVATE" });
  });
  it("retains a draft when creation cannot be confirmed", async () => {
    mocks.request.mockResolvedValue({}); const saved = vi.fn(); render(<JourneyDialog onClose={vi.fn()} onSaved={saved} />); fillJourney();
    fireEvent.click(screen.getByRole("button", { name: "Create Journey" }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be confirmed");
    expect(saved).not.toHaveBeenCalled(); expect((screen.getByLabelText("Journey title") as HTMLInputElement).value.trim()).toBe("A useful research project");
  });
  it("prevents duplicate saves and ignores a late edit after the selected journey changes", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise); const saved = vi.fn();
    const view = render(<JourneyDialog journey={summary("one")} onClose={vi.fn()} onSaved={saved} />);
    const form = screen.getByRole("dialog", { name: "Edit Journey" }).querySelector("form")!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); }); expect(mocks.request).toHaveBeenCalledOnce();
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    view.rerender(<JourneyDialog journey={summary("two")} onClose={vi.fn()} onSaved={saved} />); expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ journey: row("one", true) })); expect(saved).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Journey title") as HTMLInputElement).value).toBe("Useful journey two");
  });
  it("validates progress range and confirms the saved post belongs to this journey", async () => {
    mocks.request.mockResolvedValue({ post: post("another") }); const saved = vi.fn();
    render(<JourneyProgressDialog journey={summary()} onClose={vi.fn()} onSaved={saved} />);
    fireEvent.change(screen.getByLabelText("Progress update"), { target: { value: "A useful experiment was completed." } });
    fireEvent.change(screen.getByLabelText("Progress percentage (optional)"), { target: { value: "101" } });
    fireEvent.submit(screen.getByRole("dialog", { name: "Share progress" }).querySelector("form")!);
    expect((await screen.findByRole("alert")).textContent).toContain("between 0 and 100"); expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Progress percentage (optional)"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Publish update" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("could not be confirmed")); expect(saved).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body).progress).toBe(0);
  });
  it("publishes a real zero-percent update and blocks a duplicate pending submit", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise); const saved = vi.fn();
    render(<JourneyProgressDialog journey={summary()} onClose={vi.fn()} onSaved={saved} />);
    fireEvent.change(screen.getByLabelText("Progress update"), { target: { value: post().sanitizedBody } });
    fireEvent.change(screen.getByLabelText("Progress percentage (optional)"), { target: { value: "0" } });
    const form = screen.getByRole("dialog", { name: "Share progress" }).querySelector("form")!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); }); expect(mocks.request).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ post: { ...post(), progress: 0 } })); expect(saved).toHaveBeenCalledOnce();
  });
  it("does not allow a new progress update on a completed journey", async () => {
    render(<JourneyProgressDialog journey={{ ...summary(), status: "COMPLETED" }} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Progress update"), { target: { value: "An additional update." } });
    fireEvent.click(screen.getByRole("button", { name: "Publish update" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Reopen"); expect(mocks.request).not.toHaveBeenCalled();
  });
  it("edits an existing update and explicitly clears its optional percentage", async () => {
    const journey = adaptJourneys({ journeys: [{ ...row("one", true), posts: [post()], _count: { posts: 1, followers: 0 } }] })[0]!;
    mocks.request.mockResolvedValue({ post: { ...post(), progress: null } }); const saved = vi.fn();
    render(<JourneyProgressDialog journey={journey} post={journey.updates[0]} onClose={vi.fn()} onSaved={saved} />);
    fireEvent.change(screen.getByLabelText("Progress percentage (optional)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save update" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(mocks.request.mock.calls[0]![0]).toBe("/api/journeys/one/posts/post-one");
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body)).toEqual({ body: post().sanitizedBody, progress: null });
  });
});

describe("connected Journey detail", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  const detail = (id = "one", owner = true) => ({ ...row(id, owner), posts: [post(id)], postsNextCursor: null as string | null, _count: { posts: 1, followers: 0 } });
  const ready = (id = "one") => screen.findByRole("heading", { level: 1, name: `Useful journey ${id}` });

  it("loads a detail directly and retries temporary failure", async () => {
    mocks.request.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ journey: detail() });
    const { container } = render(<JourneyDetail journeyId="one" />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry Journey" })); await ready();
    expect(container.querySelector(".journey-detail-card")).not.toBeNull();
    expect(screen.getByRole("link", { name: "All Journeys" }).getAttribute("href")).toBe("/journeys");
    expect(mocks.request).toHaveBeenLastCalledWith("/api/journeys/one", { signal: expect.any(AbortSignal) });
  });

  it("aborts stale details when moving to another Journey", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ journey: detail("two") });
    const view = render(<JourneyDetail journeyId="one" />);
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    view.rerender(<JourneyDetail journeyId="two" />); await ready("two"); expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ journey: detail() })); expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull();
  });

  it.each([
    { name: "foreign Journey", update: post("private-other") },
    { name: "invalid percentage", update: { ...post(), progress: 101 } },
  ])("rejects initial $name progress instead of silently presenting a partial timeline", async ({ update }) => {
    mocks.request.mockResolvedValue({ journey: { ...detail(), posts: [update] } });
    const { container } = render(<JourneyDetail journeyId="one" />);
    await screen.findByText("Journey unavailable");
    expect(container.querySelectorAll("article[data-post-id]")).toHaveLength(0);
    expect(screen.queryByText("No progress updates yet")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull();
  });

  it("aborts a concurrent follow when pagination denies access and cannot resurrect from late success", async () => {
    const page = deferred<unknown>(); const follow = deferred<unknown>();
    mocks.request.mockResolvedValueOnce({ journey: { ...detail("one", false), postsNextCursor: "page2" } }).mockReturnValueOnce(page.promise).mockReturnValueOnce(follow.promise);
    render(<JourneyDetail journeyId="one" />); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Load more updates" }));
    fireEvent.click(screen.getByRole("button", { name: "Follow Journey" }));
    const followSignal = (mocks.request.mock.calls.at(-1)![1] as RequestInit).signal;
    await act(async () => page.reject(new NexusApiError("Access revoked", 403, "FORBIDDEN")));
    await screen.findByText("Journey unavailable"); expect(followSignal?.aborted).toBe(true);
    await act(async () => follow.resolve({ follower: { journeyId: "one", userId: "viewer" } }));
    expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull();
    expect(screen.queryByText(post().sanitizedBody)).toBeNull(); expect(mocks.request).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    { action: "Edit Journey", dialog: "Edit Journey", save: "Save Journey" },
    { action: "Edit progress", dialog: "Edit progress", save: "Save update" },
  ])("clears all private detail when the $dialog save loses authorization", async ({ action, dialog, save }) => {
    mocks.request.mockResolvedValueOnce({ journey: { ...detail(), visibility: "PRIVATE" } }).mockRejectedValueOnce(new NexusApiError("Access revoked", 403, "FORBIDDEN"));
    render(<JourneyDetail journeyId="one" />); await ready();
    fireEvent.click(screen.getByRole("button", { name: action }));
    fireEvent.click(within(screen.getByRole("dialog", { name: dialog })).getByRole("button", { name: save }));
    await screen.findByText("Journey unavailable");
    expect(screen.queryByRole("dialog", { name: dialog })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Useful journey one" })).toBeNull();
    expect(screen.queryByText(post().sanitizedBody)).toBeNull();
  });

  it("shows a paused Journey honestly and requires reopening before creating updates", async () => {
    mocks.request.mockResolvedValueOnce({ journey: { ...detail(), status: "PAUSED" } }).mockResolvedValueOnce({ journey: detail() });
    render(<JourneyDetail journeyId="one" />); await ready();
    expect(screen.getByText("Paused", { exact: true })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Post progress" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reopen Journey" }));
    await screen.findByRole("button", { name: "Post progress" });
    expect(JSON.parse(mocks.request.mock.calls.at(-1)![1].body)).toEqual({ completed: false });
  });

  it("keeps timeline updates after a failed page and deduplicates confirmed retry results", async () => {
    mocks.request.mockResolvedValueOnce({ journey: { ...detail(), postsNextCursor: "page2" } }).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ posts: [post(), post("one", "post-two")], nextCursor: null });
    const { container } = render(<JourneyDetail journeyId="one" />); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Load more updates" })); await screen.findByRole("alert");
    expect(container.querySelectorAll("article[data-post-id]")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Load more updates" }));
    await waitFor(() => expect(container.querySelectorAll("article[data-post-id]")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Load more updates" })).toBeNull();
    expect(mocks.request).toHaveBeenLastCalledWith("/api/journeys/one/posts?limit=20&cursor=page2", { signal: expect.any(AbortSignal) });
  });

  it("never appends a progress page containing a different Journey's updates", async () => {
    mocks.request.mockResolvedValueOnce({ journey: { ...detail(), postsNextCursor: "page2" } }).mockResolvedValueOnce({ posts: [post("private-other", "secret-post")], nextCursor: null });
    const { container } = render(<JourneyDetail journeyId="one" />); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Load more updates" })); await screen.findByRole("alert");
    expect(container.querySelector('[data-post-id="secret-post"]')).toBeNull(); expect(container.querySelectorAll("article[data-post-id]")).toHaveLength(1);
  });

  it("requires the requested completed state before hiding progress creation and can reopen", async () => {
    mocks.request.mockResolvedValueOnce({ journey: detail() }).mockResolvedValueOnce({ journey: detail() }).mockResolvedValueOnce({ journey: { ...detail(), status: "COMPLETED", completedAt: "2030-09-03T10:00:00.000Z" } }).mockResolvedValueOnce({ journey: detail() });
    render(<JourneyDetail journeyId="one" />); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Mark complete" })); await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Post progress" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Mark complete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reopen Journey" }));
    await screen.findByRole("button", { name: "Mark complete" });
    expect(mocks.request.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH").map(([, init]) => JSON.parse((init as RequestInit).body as string))).toEqual([{ completed: true }, { completed: true }, { completed: false }]);
  });

  it("requires deletion confirmation and matching response before removing an update", async () => {
    mocks.request.mockResolvedValueOnce({ journey: detail() }).mockResolvedValueOnce({ deleted: true, id: "another-post" }).mockResolvedValueOnce({ deleted: true, id: "post-one" }).mockResolvedValueOnce({ journey: { ...detail(), posts: [], _count: { posts: 0, followers: 0 } } });
    const { container } = render(<JourneyDetail journeyId="one" />); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Delete progress" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep update" })); expect(mocks.request).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Delete progress" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await within(screen.getByRole("dialog", { name: "Delete progress update?" })).findByRole("alert");
    expect(container.querySelector('[data-post-id="post-one"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(container.querySelector('[data-post-id="post-one"]')).toBeNull());
    expect(screen.queryByRole("dialog", { name: "Delete progress update?" })).toBeNull();
  });

  it("removes now-inaccessible content when a mutation is denied", async () => {
    mocks.request.mockResolvedValueOnce({ journey: detail("one", false) }).mockRejectedValueOnce(new NexusApiError("Journey is no longer available.", 404, "NOT_FOUND"));
    render(<JourneyDetail journeyId="one" />); await ready();
    expect(screen.queryByRole("button", { name: "Edit Journey" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Follow Journey" }));
    await screen.findByText("Journey unavailable"); expect(screen.queryByText(post().sanitizedBody)).toBeNull();
  });

  it("shares only the Journey page and provides a read-only fallback when clipboard is denied", async () => {
    mocks.request.mockResolvedValue({ journey: detail() });
    const writeText = vi.fn().mockRejectedValue(new Error("Permission denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<JourneyDetail journeyId="one" />); await ready(); fireEvent.click(screen.getByRole("button", { name: "Share Journey" }));
    const link = await screen.findByRole("textbox", { name: "Journey link" }) as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/journeys/one`); expect(link.readOnly).toBe(true);
    expect(writeText).toHaveBeenCalledWith(link.value); expect(link.value).not.toContain(post().sanitizedBody);
  });
});
