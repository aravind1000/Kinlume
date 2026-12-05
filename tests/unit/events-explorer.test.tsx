// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { EventsExplorer, eventDateBounds, parseEventPage } from "@/components/nexus/events-explorer";
import { CreateEventDialog } from "@/components/nexus/event-create-dialog";
import { EventCard } from "@/components/nexus/event-card";

const row = (id: string) => ({ id, title: `Gathering ${id}`, startsAt: "2035-08-15T10:00:00Z", capacity: 12, mode: "ONLINE", tags: ["Product"], attendees: [], _count: { attendees: 3 } });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

describe("compact Events explorer", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  it("renders compact actual events without the oversized promotional hero", async () => {
    mocks.request.mockResolvedValue({ events: [row("one")] }); const { container } = render(<EventsExplorer />);
    expect(await screen.findByRole("heading", { name: "Gathering one" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Events", level: 1 })).toBeDefined();
    expect(container.querySelector(".event-feature")).toBeNull();
    expect(screen.getByText("1 event shown")).toBeDefined();
  });
  it("combines server search, format and collection, and clears only filters", async () => {
    mocks.request.mockResolvedValue({ events: [row("one")] }); render(<EventsExplorer />);
    await screen.findByRole("heading", { name: "Gathering one" });
    fireEvent.click(screen.getByRole("button", { name: "Attending" }));
    fireEvent.change(screen.getByLabelText("Event format"), { target: { value: "ONLINE" } });
    fireEvent.change(screen.getByLabelText("Search events"), { target: { value: "  Product  " } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/events?limit=12&view=attending&q=Product&mode=ONLINE", expect.objectContaining({ signal: expect.any(AbortSignal) })));
    await screen.findByRole("heading", { name: "Gathering one" });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(mocks.request).toHaveBeenLastCalledWith("/api/events?limit=12&view=attending", expect.anything()));
  });
  it("deduplicates subsequent pages and keeps current results when loading more fails", async () => {
    mocks.request.mockResolvedValueOnce({ events: [row("one")], nextCursor: "page2" }).mockRejectedValueOnce(new Error("Please retry the page")).mockResolvedValueOnce({ events: [row("one"), row("two")], nextCursor: null });
    render(<EventsExplorer />); await screen.findByRole("heading", { name: "Gathering one" });
    fireEvent.click(screen.getByRole("button", { name: "Load more events" }));
    await screen.findByRole("alert"); expect(screen.getByRole("heading", { name: "Gathering one" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Load more events" }));
    await screen.findByRole("heading", { name: "Gathering two" });
    expect(screen.getAllByRole("heading", { name: "Gathering one" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load more events" })).toBeNull();
  });
  it("ignores an old load-more response after changing collections", async () => {
    const pending = deferred<unknown>();
    mocks.request.mockResolvedValueOnce({ events: [row("one")], nextCursor: "page2" }).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ events: [row("hosted")] });
    render(<EventsExplorer />); await screen.findByRole("heading", { name: "Gathering one" });
    fireEvent.click(screen.getByRole("button", { name: "Load more events" }));
    fireEvent.click(screen.getByRole("button", { name: "Hosting" }));
    await screen.findByRole("heading", { name: "Gathering hosted" });
    await act(async () => pending.resolve({ events: [row("stale")], nextCursor: null }));
    expect(screen.queryByRole("heading", { name: "Gathering stale" })).toBeNull();
  });
  it("rejects malformed successful list responses instead of showing a false empty state", async () => {
    mocks.request.mockResolvedValue({ events: "not-an-array" }); render(<EventsExplorer />);
    await screen.findByRole("heading", { name: "Events are temporarily unavailable." });
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
    expect(() => parseEventPage({ events: [{ title: "No database id" }] })).toThrow();
    expect(() => parseEventPage({ events: [], nextCursor: 123 })).toThrow();
  });
  it("clears upcoming date restrictions when opening past events", async () => {
    mocks.request.mockResolvedValue({ events: [] }); render(<EventsExplorer />);
    fireEvent.change(screen.getByLabelText("Event date"), { target: { value: "this-week" } });
    fireEvent.click(screen.getByRole("button", { name: "Past events" }));
    await waitFor(() => expect(mocks.request).toHaveBeenLastCalledWith("/api/events?limit=12&view=past", expect.anything()));
    expect(screen.queryByLabelText("Event date")).toBeNull();
  });
  it("uses inclusive local-day start and exclusive next calendar boundary", () => {
    const now = new Date(2030, 8, 29, 12);
    expect(eventDateBounds("all", now)).toEqual({});
    expect(eventDateBounds("this-week", now)).toEqual({ from: new Date(2030, 8, 29).toISOString(), to: new Date(2030, 8, 30).toISOString() });
    expect(eventDateBounds("this-month", now).to).toBe(new Date(2030, 9, 1).toISOString());
  });
  it("reloads even when calendar-week and month filters produce identical boundaries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 4, 30, 12));
    try {
      mocks.request.mockResolvedValue({ events: [row("one")] }); render(<EventsExplorer />);
      await screen.findByRole("heading", { name: "Gathering one" });
      fireEvent.change(screen.getByLabelText("Event date"), { target: { value: "this-week" } });
      await screen.findByRole("heading", { name: "Gathering one" });
      const endpoint = mocks.request.mock.calls.at(-1)![0];
      fireEvent.change(screen.getByLabelText("Event date"), { target: { value: "this-month" } });
      await screen.findByRole("heading", { name: "Gathering one" });
      expect(mocks.request.mock.calls.filter(([url]) => url === endpoint)).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });
  it("rejects unknown RSVP status without pretending a user joined", async () => {
    mocks.request.mockResolvedValue({ attendee: { eventId: "one", status: "UNKNOWN" } }); const changed = vi.fn();
    render(<EventCard event={parseEventPage({ events: [row("one")] }).items[0]!} onRsvpChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "RSVP" }));
    expect((await screen.findByRole("alert")).textContent).toContain("couldn’t confirm"); expect(changed).not.toHaveBeenCalled();
  });
});

describe("event creation", () => {
  beforeEach(() => vi.resetAllMocks()); afterEach(cleanup);
  function fill() {
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Thoughtful product gathering" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "A focused discussion with builders about their next useful product." } });
    fireEvent.change(screen.getByLabelText("Starts (your local time)"), { target: { value: "2035-08-15T10:00" } });
    fireEvent.change(screen.getByLabelText("Meeting URL"), { target: { value: "https://example.com/meeting" } });
  }
  it("deduplicates topics and only closes on confirmed creation", async () => {
    mocks.request.mockResolvedValue({ event: { id: "created" } }); const onCreated = vi.fn();
    render(<CreateEventDialog onClose={vi.fn()} onCreated={onCreated} />); fill();
    fireEvent.change(screen.getByLabelText("Tags"), { target: { value: "Product, Product, AI" } });
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body).tags).toEqual(["Product", "AI"]);
  });
  it("preserves draft on malformed success and validates ending after start", async () => {
    mocks.request.mockResolvedValue({}); const onCreated = vi.fn();
    render(<CreateEventDialog onClose={vi.fn()} onCreated={onCreated} />); fill();
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Check Hosting"); expect(onCreated).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Ends (optional)"), { target: { value: "2035-08-15T09:00" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create event" }).closest("form")!);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("after its start"));
    expect(mocks.request).toHaveBeenCalledOnce();
  });
});
