// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { EventEditor, OpportunityEditor } from "@/components/nexus/resource-editors";
import { ResourceDialog } from "@/components/nexus/resource-dialog";
import { OpportunityDetail } from "@/components/nexus/opportunity-detail";
import { EventDetail } from "@/components/nexus/event-detail";
import { EventsExplorer } from "@/components/nexus/network-spaces";
import { EventCard } from "@/components/nexus/cards";

const opportunity = { id: "listing-1", type: "PROJECT", title: "Build a useful prototype", description: "A detailed project looking for a thoughtful frontend collaborator.", remote: true, location: "Bengaluru", deadline: "2030-09-20T10:00:00Z", skills: [{ skill: { name: "React" } }], visibility: "PUBLIC", budgetMin: "100", budgetMax: "200", currency: "INR", applicationLimit: 5 };
const event = { id: "event-1", title: "A thoughtful gathering", description: "A focused conversation about building useful products with a small group.", startsAt: "2030-09-20T10:00:00Z", endsAt: "2030-09-20T11:00:00Z", timezone: "Asia/Kolkata", location: "", mode: "ONLINE", capacity: 20, meetingUrl: "https://meet.example.test/private-room", tags: ["Product"] };
const eventDetail = { ...event, owner: true, viewerStatus: null, attendees: [], _count: { attendees: 0 } };

describe("resource editing and actions", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("saves edited opportunity metadata and explicitly clears optional values", async () => {
    mocks.request.mockResolvedValue({}); const onSaved = vi.fn();
    render(<OpportunityEditor opportunity={opportunity} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "A revised prototype project" } });
    for (const label of ["Location", "Deadline (your local time)", "Minimum budget", "Maximum budget", "Currency code", "Application limit"]) fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Skills, separated by commas", { exact: false }), { target: { value: "React, TypeScript, React" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opportunity" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(mocks.request.mock.calls[0]?.[0]).toBe("/api/opportunities/listing-1");
    expect(JSON.parse(mocks.request.mock.calls[0]?.[1].body)).toMatchObject({ title: "A revised prototype project", location: null, deadline: null, budgetMin: null, budgetMax: null, currency: null, applicationLimit: null, skills: ["React", "TypeScript"] });
  });

  it("keeps the draft open after a failed save so it can be corrected and retried", async () => {
    mocks.request.mockRejectedValueOnce(new Error("Capacity is below confirmed attendance."));
    const onSaved = vi.fn(); render(<EventEditor event={event} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Updated gathering title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Capacity is below"));
    expect((screen.getByLabelText("Event title") as HTMLInputElement).value).toBe("Updated gathering title");
    expect(onSaved).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ event: { ...event, title: "Updated gathering title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  });

  it("clears an online meeting when switching to in-person and removes optional end/capacity", async () => {
    mocks.request.mockResolvedValue({ event: { ...event, mode: "OFFLINE", meetingUrl: null, endsAt: null, capacity: null, location: "Studio 4" } }); const onSaved = vi.fn();
    render(<EventEditor event={event} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "OFFLINE" } });
    fireEvent.change(screen.getByLabelText("Location or venue"), { target: { value: "Studio 4" } });
    fireEvent.change(screen.getByLabelText("Ends (your local time, optional)"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Capacity (blank for unlimited)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(JSON.parse(mocks.request.mock.calls[0]?.[1].body)).toMatchObject({ mode: "OFFLINE", meetingUrl: null, endsAt: null, capacity: null, location: "Studio 4", timezone: "Asia/Kolkata" });
  });

  it("does not confirm an event edit from an unrelated response and keeps the draft", async () => {
    mocks.request.mockResolvedValueOnce({ event: { ...event, id: "another-event" } });
    const onSaved = vi.fn(); render(<EventEditor event={event} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Keep this useful draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("could not be confirmed"));
    expect(onSaved).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Event title") as HTMLInputElement).value).toBe("Keep this useful draft");
    expect((screen.getByRole("button", { name: "Save event" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("sends one edit when the same event form is synchronously submitted twice", async () => {
    let confirm!: (value: { event: typeof event }) => void;
    mocks.request.mockReturnValueOnce(new Promise<{ event: typeof event }>((resolve) => { confirm = resolve; }));
    const onSaved = vi.fn(); render(<EventEditor event={event} onClose={vi.fn()} onSaved={onSaved} />);
    const form = screen.getByRole("dialog", { name: "Edit event" }).querySelector("form");
    if (!form) throw new Error("Event editor did not render its form");
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    expect(mocks.request).toHaveBeenCalledOnce();
    expect((screen.getByLabelText("Event title") as HTMLInputElement).closest("fieldset")?.disabled).toBe(true);
    await act(async () => { confirm({ event }); });
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("aborts an old event edit when the selected resource changes and ignores its late confirmation", async () => {
    let confirm!: (value: { event: typeof event }) => void;
    mocks.request.mockReturnValueOnce(new Promise<{ event: typeof event }>((resolve) => { confirm = resolve; }));
    const onSaved = vi.fn(); const view = render(<EventEditor event={event} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Old resource draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event" }));
    const signal = (mocks.request.mock.calls[0]?.[1] as RequestInit).signal;
    expect(signal?.aborted).toBe(false);
    view.rerender(<EventEditor event={{ ...event, id: "event-2", title: "Second resource gathering" }} onClose={vi.fn()} onSaved={onSaved} />);
    expect(signal?.aborted).toBe(true);
    expect((screen.getByLabelText("Event title") as HTMLInputElement).value).toBe("Second resource gathering");
    await act(async () => { confirm({ event }); });
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "Save event" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("contains keyboard focus, blocks dismissal during saves and restores the trigger", () => {
    const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus();
    const close = vi.fn(); const view = render(<ResourceDialog title="Edit resource" description="Update details" onClose={close} busy><input aria-label="Title" /><button>Save</button></ResourceDialog>);
    expect(document.activeElement).toBe(screen.getByLabelText("Title"));
    screen.getByRole("button", { name: "Save" }).focus(); fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByLabelText("Title"));
    fireEvent.keyDown(document, { key: "Escape" }); expect(close).not.toHaveBeenCalled();
    view.rerender(<ResourceDialog title="Edit resource" description="Update details" onClose={close}><input aria-label="Title" /><button>Save</button></ResourceDialog>);
    fireEvent.keyDown(document, { key: "Escape" }); expect(close).toHaveBeenCalledOnce();
    view.unmount(); expect(document.activeElement).toBe(trigger); trigger.remove();
  });

  it("keeps dismissal outside the scrolling form without replacing a draft on viewport changes", () => {
    const close = vi.fn();
    render(<ResourceDialog title="Create event" description="Share your next gathering" onClose={close}>
      <form><input aria-label="Event title" defaultValue="A small gathering" /><button type="submit">Create event</button></form>
    </ResourceDialog>);
    const dialog = screen.getByRole("dialog", { name: "Create event" });
    const body = dialog.querySelector("[data-resource-dialog-body]");
    const title = screen.getByLabelText("Event title");
    expect(body?.contains(title)).toBe(true);
    expect(body?.contains(screen.getByRole("button", { name: "Close" }))).toBe(false);
    fireEvent.change(title, { target: { value: "Keep my draft after rotation" } });
    fireEvent(window, new Event("resize"));
    expect(screen.getByLabelText("Event title")).toBe(title);
    expect((title as HTMLInputElement).value).toBe("Keep my draft after rotation");
    expect(dialog.querySelector("[style]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps owner listing controls accessible when only application loading fails", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url.endsWith("/applications")) throw new Error("Offline");
      return { opportunity: { ...opportunity, owner: true, status: "OPEN", applications: [] } };
    });
    render(<OpportunityDetail opportunityId="listing-1" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit opportunity" })).toBeDefined());
    expect(screen.getByRole("button", { name: "Retry applications" })).toBeDefined();
    expect(screen.queryByText("Opportunity unavailable")).toBeNull();
  });

  it("copies only the event page link and provides a manual fallback if clipboard access fails", async () => {
    mocks.request.mockResolvedValue({ event: eventDetail });
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    render(<EventDetail eventId="event-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Share event" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(`${window.location.origin}/events/event-1`));
    expect(copy.mock.calls[0]?.[0]).not.toContain("private-room");
    copy.mockRejectedValueOnce(new Error("Denied"));
    fireEvent.click(screen.getByRole("button", { name: "Share event" }));
    await waitFor(() => expect((screen.getByLabelText("Event link") as HTMLInputElement).value).toBe(`${window.location.origin}/events/event-1`));
  });

  it("downloads a calendar file through the visible event action and releases its URL", async () => {
    mocks.request.mockResolvedValue({ event: eventDetail });
    render(<EventDetail eventId="event-1" />);
    const download = await screen.findByRole("button", { name: "Add to calendar" });
    const createObjectURL = vi.fn(() => "blob:calendar-download"); const revokeObjectURL = vi.fn();
    const NativeURL = URL;
    vi.stubGlobal("URL", class extends NativeURL { static override createObjectURL = createObjectURL; static override revokeObjectURL = revokeObjectURL; });
    let filename = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });
    vi.useFakeTimers();
    try {
      fireEvent.click(download);
      expect(createObjectURL).toHaveBeenCalledOnce();
      expect(filename).toBe("a-thoughtful-gathering.ics");
      expect(screen.getByRole("status").textContent).toContain("Calendar file downloaded");
      act(() => { vi.runOnlyPendingTimers(); });
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:calendar-download");
    } finally { vi.useRealTimers(); }
  });

  it("loads hosting and event history from the server and makes archived cards view-only", async () => {
    mocks.request.mockResolvedValue({ events: [] }); render(<EventsExplorer />);
    fireEvent.click(screen.getByRole("button", { name: "Hosting" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/events?limit=12&view=hosting", { signal: expect.any(AbortSignal) }));
    fireEvent.click(screen.getByRole("button", { name: "Past events" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/events?limit=12&view=past", { signal: expect.any(AbortSignal) }));
    cleanup();
    render(<EventCard event={{ id: "ended", title: "Previous gathering", organizer: "You", day: "01", month: "JAN", time: "10:00", location: "Studio", mode: "Offline", attendees: 4, capacity: 10, tags: [], startsAt: "2020-01-01T00:00:00Z" }} />);
    expect(screen.queryByRole("button", { name: "RSVP" })).toBeNull();
    expect(screen.getByRole("link", { name: "View event" })).toBeDefined();
  });
});
