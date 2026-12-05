// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), push: vi.fn(), query: "" }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }), useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));

import { SearchExperience } from "@/components/nexus/search-experience";
import { SearchResult } from "@/components/nexus/search-result";
import { NexusApiError } from "@/components/nexus/api-client";
import { HumanCompiler } from "@/components/nexus/human-compiler";

function response(overrides: Record<string, unknown> = {}) {
  return { people: [], opportunities: [], circles: [], events: [], projects: [], pagination: { page: 1, hasMore: false }, ...overrides };
}
function person(id = "ada", name = "Ada Lovelace") {
  return { id, name, headline: "Building useful learning tools", avatarUrl: "/api/media/ada", skills: ["Python", "Teaching", "Product design"] };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("compact global search workspace", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.query = ""; });
  afterEach(cleanup);

  it("starts without a paid search and navigates only after an explicit submit", async () => {
    mocks.request.mockResolvedValue(response({ people: [person()] }));
    const view = render(<SearchExperience />);
    expect(screen.getByRole("heading", { level: 1, name: "Search" })).toBeDefined();
    const input = screen.getByRole("textbox", { name: "Global search" });
    fireEvent.change(input, { target: { value: "  Python  " } });
    expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.submit(screen.getByRole("search", { name: "Network search" }));
    expect(mocks.push).toHaveBeenCalledWith("/search?q=Python", { scroll: false });
    mocks.query = "q=Python";
    view.rerender(<SearchExperience />);
    expect(await screen.findByRole("link", { name: /Ada Lovelace/ })).toBeDefined();
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.request.mock.calls[0]?.[0]).toBe("/api/search?q=Python&type=all&page=1&limit=8");
    expect(screen.getByRole("status").textContent).toContain("Showing 1 result");
    expect(screen.getByRole("link", { name: /Ada Lovelace/ }).textContent).toContain("Python · Teaching · Product design");
  });

  it("synchronizes the query and category with history, cancels stale requests, and ignores late results", async () => {
    const old = deferred<unknown>();
    mocks.query = "q=Python&type=people&page=2";
    mocks.request.mockReturnValueOnce(old.promise).mockResolvedValueOnce(response({ circles: [{ id: "circle", name: "Design circle", memberCount: 9 }] }));
    const view = render(<SearchExperience />);
    const firstSignal = mocks.request.mock.calls[0]?.[1]?.signal as AbortSignal;
    const input = screen.getByRole("textbox", { name: "Global search" });
    input.focus();
    expect(firstSignal.aborted).toBe(false);
    mocks.query = "q=Design&type=circles";
    view.rerender(<SearchExperience />);
    expect(firstSignal.aborted).toBe(true);
    expect(await screen.findByRole("link", { name: /Design circle/ })).toBeDefined();
    expect((screen.getByRole("textbox", { name: "Global search" }) as HTMLInputElement).value).toBe("Design");
    expect(document.activeElement).toBe(input);
    expect(within(screen.getByRole("navigation", { name: "Search categories" })).getByRole("button", { name: "Circles" }).getAttribute("aria-current")).toBe("page");
    await act(async () => { old.resolve(response({ people: [person()] })); });
    expect(screen.queryByRole("link", { name: /Ada Lovelace/ })).toBeNull();
    expect(screen.getByText("9 members")).toBeDefined();
  });

  it("keeps category pagination in the URL without inventing total counts", async () => {
    mocks.query = "q=Python&type=people&page=2";
    mocks.request.mockResolvedValue(response({ people: [person()], circles: [{ id: "hidden-category", name: "Not a people result" }], pagination: { page: 2, hasMore: true } }));
    render(<SearchExperience />);
    await screen.findByRole("link", { name: /Ada Lovelace/ });
    expect(screen.queryByText("Not a people result")).toBeNull();
    expect(screen.getByText("Page 2")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(mocks.push).toHaveBeenLastCalledWith("/search?q=Python&type=people&page=3", { scroll: false });
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(mocks.push).toHaveBeenLastCalledWith("/search?q=Python&type=people", { scroll: false });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Search categories" })).getByRole("button", { name: "Events" }));
    expect(mocks.push).toHaveBeenLastCalledWith("/search?q=Python&type=events", { scroll: false });
    expect(screen.getByRole("status").textContent).toContain("Showing 1 result");
    expect(screen.queryByText(/total/i)).toBeNull();
  });

  it("can return from an empty page and does not offer a nonexistent next page", async () => {
    mocks.query = "q=Python&type=people&page=2";
    mocks.request.mockResolvedValue(response());
    render(<SearchExperience />);
    expect(await screen.findByText(/There are no more results on this page/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(mocks.push).toHaveBeenCalledWith("/search?q=Python&type=people", { scroll: false });
  });

  it("opens a category from its compact results section", async () => {
    mocks.query = "q=Python";
    mocks.request.mockResolvedValue(response({ people: [person()] }));
    render(<SearchExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "See all people" }));
    expect(mocks.push).toHaveBeenCalledWith("/search?q=Python&type=people", { scroll: false });
  });

  it("clears the active query and aborts the in-flight request", async () => {
    mocks.query = "q=Python&type=people";
    const pending = deferred<unknown>();
    mocks.request.mockReturnValue(pending.promise);
    const view = render(<SearchExperience />);
    const signal = mocks.request.mock.calls[0]?.[1]?.signal as AbortSignal;
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(mocks.push).toHaveBeenCalledWith("/search?type=people", { scroll: false });
    mocks.query = "type=people";
    view.rerender(<SearchExperience />);
    expect(signal.aborted).toBe(true);
    expect((screen.getByRole("textbox", { name: "Global search" }) as HTMLInputElement).value).toBe("");
    await act(async () => { pending.resolve(response({ people: [person()] })); });
    expect(screen.queryByText("Ada Lovelace")).toBeNull();
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it.each(["x", "x".repeat(161)])("does not search an invalid URL query %s", (query) => {
    mocks.query = new URLSearchParams({ q: query }).toString();
    render(<SearchExperience />);
    expect(mocks.request).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: "Global search" });
    expect(input.getAttribute("maxlength")).toBe("160");
    expect(screen.getByRole("button", { name: "Search" }).hasAttribute("disabled")).toBe(true);
    fireEvent.submit(screen.getByRole("search", { name: "Network search" }));
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("surfaces plan-limit recovery, retains the query, and retries the same committed search", async () => {
    mocks.query = "q=Python";
    mocks.request.mockRejectedValueOnce(new NexusApiError("Daily searches used.", 429, "PLAN_LIMIT_REACHED")).mockResolvedValueOnce(response());
    render(<SearchExperience />);
    expect(await screen.findByRole("link", { name: "Compare plans" })).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain("Daily searches used.");
    fireEvent.change(screen.getByRole("textbox", { name: "Global search" }), { target: { value: "Unsaved draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/No grounded result for “Python”/)).toBeDefined();
    expect(mocks.request.mock.calls[1]?.[0]).toContain("q=Python");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it.each([null, {}, { people: "bad" }, { people: [{ name: "Missing identity" }] }, response({ pagination: { hasMore: "yes" } })])("treats malformed responses as failures, not a valid empty network", async (payload) => {
    mocks.query = "q=Python";
    mocks.request.mockResolvedValue(payload);
    render(<SearchExperience />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Search could not reach the live Kinlume graph.");
    expect(screen.queryByText(/No grounded result/)).toBeNull();
  });

  it("repeats a submitted search without a history entry or duplicate requests", async () => {
    mocks.query = "q=Python";
    mocks.request.mockResolvedValue(response());
    render(<SearchExperience />);
    await screen.findByText(/No grounded result/);
    fireEvent.submit(screen.getByRole("search", { name: "Network search" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    expect(mocks.push).not.toHaveBeenCalled();
  });
});

describe("compact search result rows", () => {
  afterEach(cleanup);

  it("shows permitted profile photos, falls back on image errors, and encodes destination identities", () => {
    render(<SearchResult group="people" item={person("person/id")} />);
    const row = screen.getByRole("link", { name: /Ada Lovelace/ });
    expect(row.getAttribute("href")).toBe("/profile/person%2Fid");
    const photo = row.querySelector("img");
    expect(photo?.getAttribute("src")).toBe("/api/media/ada");
    fireEvent.error(photo!);
    expect(row.querySelector("img")).toBeNull();
    expect(within(row).getByText("AL")).toBeDefined();
  });

  it.each(["javascript:alert(1)", "//tracking.example/photo", "/\\tracking.example/photo", "https://tracking.example/\nphoto"])("does not render an unsafe avatar URL %s", (avatarUrl) => {
    const view = render(<SearchResult group="people" item={{ ...person(), avatarUrl }} />);
    expect(view.container.querySelector("img")).toBeNull();
  });

  it("presents concrete opportunity and event metadata without invented descriptions", () => {
    render(<><SearchResult group="opportunities" item={{ id: "role", title: "Build learning tools", type: "COFOUNDER", remote: true }} /><SearchResult group="events" item={{ id: "event", title: "Design workshop", startsAt: "2026-11-12T12:00:00Z", mode: "ONLINE" }} /></>);
    expect(screen.getByRole("link", { name: /Build learning tools/ }).textContent).toContain("cofounder · Remote");
    expect(screen.getByRole("link", { name: /Design workshop/ }).textContent).toContain("Nov 12, 2026 · Online");
    expect(screen.queryByText("Kinlume record")).toBeNull();
  });

  it("opens accessible project details and restores trigger focus on Escape", () => {
    render(<SearchResult group="projects" item={{ id: "project", title: "Learning tools", description: "Adaptive tools for teachers.", status: "IN_PROGRESS" }} />);
    const trigger = screen.getByRole("button", { name: "View Learning tools" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(within(screen.getByRole("dialog", { name: "Learning tools" })).getByText("Adaptive tools for teachers.")).toBeDefined();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("compiler search handoff", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);
  it("keeps generated role search queries within the global limit using a whole skill", async () => {
    const skill = "Distributed systems architecture and observability practices for reliable application deployments";
    mocks.request.mockResolvedValue({ objective: "Build a useful education product", proposalId: "39d851ab-ece3-4ca1-8ca8-a1a5c47a1602", expiresAt: "2028-01-01T00:00:00.000Z", gaps: [], candidates: [{ role: "Engineer", rationale: "Deliver the application", requiredSkills: [skill, skill], candidate: null, compatibility: null, roleFit: null, matchedSkills: [], missingSkills: [skill], selectionReason: "No eligible candidate yet." }] });
    render(<HumanCompiler initialObjective="Build a useful education product" />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    const link = await screen.findByRole("link", { name: "Search this role" });
    const target = new URL(link.getAttribute("href")!, "http://localhost");
    expect(target.searchParams.get("q")).toBe(skill);
    expect(target.searchParams.get("q")!.length).toBeLessThanOrEqual(160);
  });
});
