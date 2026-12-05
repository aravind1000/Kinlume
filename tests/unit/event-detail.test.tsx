// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { EventDetail } from "@/components/nexus/event-detail";
import { NexusApiError } from "@/components/nexus/api-client";

const base = {
  id: "event-one", title: "A useful product roundtable", description: "A focused gathering to exchange useful questions and practical engineering lessons.",
  startsAt: "2031-09-20T10:00:00.000Z", endsAt: "2031-09-20T11:00:00.000Z", timezone: "Asia/Kolkata", mode: "ONLINE", location: null as string | null,
  capacity: 2, tags: ["Product"], owner: false, viewerStatus: null as string | null, cancelledAt: null as string | null,
  meetingUrl: null as string | null, conversation: null as { id: string } | null,
  organizer: { id: "organizer", profile: { firstName: "Asha", lastName: "Rao", headline: "Product builder", avatarUrl: null } },
  _count: { attendees: 2 }, attendeesTruncated: false,
  attendees: [
    { id: "attendance-one", user: { id: "public-member", profile: { firstName: "Neha" as string | null, lastName: "Shah" as string | null, avatarUrl: null } } },
    { id: "attendance-two", user: { id: "private-member", profile: { firstName: null, lastName: null, avatarUrl: null } } },
  ],
};
const event = (overrides: Partial<typeof base> = {}) => ({ ...base, ...overrides });
function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}
const requests = (method: string) => mocks.request.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === method);
async function ready(title = base.title) { await screen.findByRole("heading", { name: title, level: 1 }); }

describe("compact Event detail", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("loads a linked event directly and retries a failed request without fabricated data", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("This event could not be loaded.", 503, "UNAVAILABLE")).mockResolvedValueOnce({ event: event() });
    const { container } = render(<EventDetail eventId="event-one" />);
    await screen.findByText("Event unavailable");
    expect(screen.queryByRole("heading", { name: base.title })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready();
    expect(container.querySelector(".event-detail-page")).not.toBeNull();
    expect(container.querySelector(".event-detail-card")).not.toBeNull();
    expect(mocks.request).toHaveBeenCalledWith("/api/events/event-one", { signal: expect.any(AbortSignal) });
    expect(screen.getByRole("link", { name: "All events" }).getAttribute("href")).toBe("/events");
  });

  it("rejects a detail payload for a different event", async () => {
    mocks.request.mockResolvedValue({ event: event({ id: "another-event" }) });
    render(<EventDetail eventId="event-one" />);
    await screen.findByText("Event unavailable");
    expect(screen.queryByRole("button", { name: "RSVP" })).toBeNull();
  });

  it.each([
    { attendee: { eventId: "event-one", status: "UNKNOWN" } },
    { attendee: { eventId: "another-event", status: "RSVP" } },
    { attendee: { status: "RSVP" } },
  ])("does not confirm attendance from an unverified mutation response %j", async (response) => {
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? response : { event: event() });
    render(<EventDetail eventId="event-one" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "RSVP" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("Your place is confirmed.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Join online meeting" })).toBeNull();
    expect(screen.getByRole("button", { name: "RSVP" }).hasAttribute("disabled")).toBe(false);
    expect(mocks.request.mock.calls.filter(([, init]) => !(init as RequestInit | undefined)?.method)).toHaveLength(1);
  });

  it("keeps a confirmed waitlist response distinct from an actual place", async () => {
    let waiting = false;
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") { waiting = true; return { attendee: { eventId: "event-one", status: "WAITLISTED" } }; }
      return { event: event({ viewerStatus: waiting ? "WAITLISTED" : null }) };
    });
    render(<EventDetail eventId="event-one" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "RSVP" }));
    await screen.findByRole("button", { name: "Leave waiting list" });
    expect(screen.getByRole("status").textContent).toContain("a place has not been confirmed");
    expect(screen.getByRole("button", { name: "Check for an available place" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Join online meeting" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Event conversation" })).toBeNull();
  });

  it("prevents duplicate synchronous RSVPs while the first request is pending", async () => {
    const pending = deferred<unknown>();
    let confirmed = false;
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? pending.promise : { event: event({ viewerStatus: confirmed ? "RSVP" : null }) });
    render(<EventDetail eventId="event-one" />);
    await ready();
    const button = screen.getByRole("button", { name: "RSVP" });
    act(() => { button.click(); button.click(); });
    expect(requests("POST")).toHaveLength(1);
    confirmed = true;
    await act(async () => { pending.resolve({ attendee: { eventId: "event-one", status: "RSVP" } }); });
    await screen.findByRole("button", { name: "Cancel RSVP" });
  });

  it("aborts the old detail request and ignores its late result after navigation", async () => {
    const first = deferred<unknown>();
    mocks.request.mockImplementation(async (url: string) => url.endsWith("event-one") ? first.promise : { event: event({ id: "event-two", title: "The next gathering" }) });
    const view = render(<EventDetail eventId="event-one" />);
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    const firstSignal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    view.rerender(<EventDetail eventId="event-two" />);
    await ready("The next gathering");
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => { first.resolve({ event: event() }); });
    expect(screen.getByRole("heading", { name: "The next gathering" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: base.title })).toBeNull();
  });

  it("does not carry a late RSVP notice into a different event", async () => {
    const pending = deferred<unknown>();
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => init?.method === "POST" ? pending.promise : { event: url.endsWith("event-two") ? event({ id: "event-two", title: "The next gathering" }) : event() });
    const view = render(<EventDetail eventId="event-one" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "RSVP" }));
    view.rerender(<EventDetail eventId="event-two" />);
    await ready("The next gathering");
    await act(async () => { pending.resolve({ attendee: { eventId: "event-one", status: "RSVP" } }); });
    expect(screen.queryByText("Your place is confirmed.")).toBeNull();
    expect(screen.getByRole("button", { name: "RSVP" }).hasAttribute("disabled")).toBe(false);
  });

  it("searches only projected attendee names and preserves the anonymous member fallback", async () => {
    mocks.request.mockResolvedValue({ event: event() });
    render(<EventDetail eventId="event-one" />);
    await ready();
    expect(screen.getByRole("link", { name: /Neha Shah/ }).getAttribute("href")).toBe("/profile/public-member");
    expect(screen.getByText("Kinlume member", { exact: true })).toBeDefined();
    expect(document.querySelector('a[href="/profile/private-member"]')).toBeNull();
    expect(screen.queryByText("private-member", { exact: true })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search attendees" }), { target: { value: " neha " } });
    expect(screen.getByRole("link", { name: /Neha Shah/ })).toBeDefined();
    expect(screen.queryByText("Kinlume member", { exact: true })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search attendees" }), { target: { value: "Nobody matches" } });
    expect(screen.queryByRole("link", { name: /Neha Shah/ })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search attendees" }), { target: { value: "" } });
    expect(screen.getByText("Kinlume member", { exact: true })).toBeDefined();
  });

  it("hides stale meeting and conversation links when an event is cancelled", async () => {
    mocks.request.mockResolvedValue({ event: event({ owner: true, viewerStatus: "RSVP", cancelledAt: "2026-09-30T10:00:00.000Z", meetingUrl: "https://example.com/private-room", conversation: { id: "private-chat" } }) });
    render(<EventDetail eventId="event-one" />);
    await ready();
    expect(screen.getByText("Cancelled", { exact: true })).toBeDefined();
    for (const name of ["Join online meeting", "Event conversation"]) expect(screen.queryByRole("link", { name })).toBeNull();
    for (const name of ["RSVP", "Edit event", "Add to calendar", "Cancel event"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("requires confirmation before cancelling and rejects an unconfirmed cancellation payload", async () => {
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "DELETE" ? { event: { id: "event-one", cancelledAt: null } } : { event: event({ owner: true }) });
    render(<EventDetail eventId="event-one" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Cancel event" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep event" }));
    expect(requests("DELETE")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Cancel event" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm cancellation" }));
    await waitFor(() => expect(screen.getAllByRole("alert").some((alert) => /could not|confirm|invalid|unexpected/i.test(alert.textContent ?? ""))).toBe(true));
    expect(screen.queryByText("Cancelled", { exact: true })).toBeNull();
    expect(screen.queryByText("Event cancelled. Registered attendees have been notified.")).toBeNull();
  });

  it("opens a keyboard-focused owner editor without losing the event detail", async () => {
    mocks.request.mockResolvedValue({ event: event({ owner: true, meetingUrl: "https://example.com/private-room" }) });
    render(<EventDetail eventId="event-one" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Edit event" }));
    const editor = screen.getByRole("dialog", { name: "Edit event" });
    expect(document.activeElement).toBe(within(editor).getByRole("textbox", { name: "Event title" }));
    expect((within(editor).getByRole("textbox", { name: "Event title" }) as HTMLInputElement).value).toBe(base.title);
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Edit event" })).toBeNull();
    expect(screen.getByRole("heading", { name: base.title, level: 1 })).toBeDefined();
  });
});
